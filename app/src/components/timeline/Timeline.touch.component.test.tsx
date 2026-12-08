import { describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { callZvid } from "../../component-test/control.ts";
import { usePhone, useTablet } from "../../component-test/viewport.ts";
import {
  AUDIO_VIDEO,
  addClip,
  addLayers,
  boxOf,
  centerOf,
  click,
  drag,
  findByRole,
  hold,
  isVisible,
  liftSecondFinger,
  moveFinger,
  PLAYWRIGHT_TEST_TIMEOUT,
  playheadQ,
  query,
  renderApp,
  settledPlayheadQ,
  tap,
  timelineEdges,
  touch,
  VIDEO,
  visibleByRole,
  wait,
} from "../../mobile/phone-app-test-utils.tsx";
import { Timeline } from "./Timeline";

// The phone's timeline by touch (#1168): swipes scrub under a centered
// playhead, pinches zoom, taps select and holds draw or move. These mount
// the whole editor, since a touch edits the session and moves the
// playhead; they get the e2e specs' time to run.

const clipCount = () => document.querySelectorAll(".clip-card").length;
const selection = () => document.querySelector(".timeline-selection");

// The finest grid the lane draws, in px.
function gridCellPx(lane: Element) {
  const sizes = getComputedStyle(lane).backgroundSize.split(",");
  return Number.parseFloat(sizes[sizes.length - 1]);
}

// Times a `drag` from `from` to `to` as an idle runner would send it, by
// how far along its 12 moves 16 ms apart the finger is, until restored. A
// slow runner sends a swipe late and bunched, so the finger's speed on
// release, and how far it flings, would drift run to run (#1511).
function paceSwipe(from: { x: number }, to: { x: number }) {
  const moveMs = 16;
  const swipeMs = 12 * moveMs;
  const now = performance.now;
  const start = now.call(performance);
  let at = start;
  const onTouch = (event: TouchEvent) => {
    const x = event.changedTouches[0]?.clientX ?? to.x;
    at =
      event.type === "touchend"
        ? start + swipeMs + moveMs
        : start + (swipeMs * (x - from.x)) / (to.x - from.x);
  };
  const types = ["touchstart", "touchmove", "touchend"] as const;
  for (const type of types) {
    window.addEventListener(type, onTouch, { capture: true });
  }
  performance.now = () => at;
  return () => {
    performance.now = now;
    for (const type of types) {
      window.removeEventListener(type, onTouch, { capture: true });
    }
  };
}

// The vertical middle of Layer 1's lane.
function laneMiddleY() {
  const lane = boxOf('[data-timeline-lane-id="1"]');
  return lane.y + lane.height / 2;
}

describe(`${Timeline.name} on a phone`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  test("the playhead stays centered while a swipe scrubs", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    const scroll = centerOf(".timeline-scroll");
    const clipBefore = boxOf(".clip-card");
    const y = centerOf(".clip-card").y;
    // Starting on the clip, which a swipe scrolls past instead of moving.
    await drag({ x: scroll.x + 100, y }, { x: scroll.x - 60, y });
    await expect.poll(playheadQ).toBeGreaterThan(1);
    const line = boxOf(".timeline-playhead-marker").left;
    const view = boxOf(".timeline-scroll");
    expect(Math.abs(line - (view.left + view.width / 2))).toBeLessThan(4);
    // The clip scrolled with the timeline, and kept its time.
    const clipAfter = boxOf(".clip-card");
    const scrolled = query(".timeline-scroll").scrollLeft;
    expect(Math.abs(clipAfter.x + scrolled - clipBefore.x)).toBeLessThan(2);
  });

  // #1204: time 0 hugs the labels, with no lead-in before it. From there a
  // swipe moves the playhead to the center, and only then scrolls.
  test("the timeline starts at the labels, and the playhead moves to the center from there", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    await userEvent.keyboard("{Escape}");
    const start = timelineEdges();
    // Within the lane's 1px border.
    expect(Math.abs(start.lane - start.labels)).toBeLessThanOrEqual(1);
    expect(Math.abs(start.line - start.labels)).toBeLessThan(4);
    expect(Math.abs(boxOf(".clip-card").x - start.labels)).toBeLessThan(4);
    expect(start.scrollLeft).toBe(0);

    const scroll = centerOf(".timeline-scroll");
    const y = centerOf(".clip-card").y;
    // A short swipe left moves the playhead, not the timeline. It stops
    // before lifting, so it doesn't fling on.
    await drag({ x: scroll.x + 60, y }, { x: scroll.x + 20, y }, 0, 150);
    await expect.poll(playheadQ).toBeGreaterThan(0);
    const moved = timelineEdges();
    expect(moved.scrollLeft).toBe(0);
    expect(moved.line - start.line).toBeGreaterThan(30);
    expect(moved.line - start.line).toBeLessThan(50);

    // A longer one carries it to the center, and the timeline scrolls on.
    await drag({ x: scroll.x + 100, y }, { x: scroll.x - 100, y }, 0, 150);
    await expect.poll(() => timelineEdges().scrollLeft).toBeGreaterThan(0);
    const centered = timelineEdges();
    expect(Math.abs(centered.line - centered.center)).toBeLessThan(4);

    // Swiping all the way back brings it to time 0 at the labels' edge.
    await settledPlayheadQ();
    await drag({ x: scroll.x - 120, y }, { x: scroll.x + 150, y });
    await drag({ x: scroll.x - 120, y }, { x: scroll.x + 150, y });
    await expect.poll(playheadQ).toBe(0);
    const back = timelineEdges();
    expect(back.scrollLeft).toBe(0);
    expect(Math.abs(back.line - back.labels)).toBeLessThan(4);

    // Playback from 0 moves the playhead to the center, then scrolls.
    await click("button", "Play", { exact: true });
    await expect
      .poll(() => timelineEdges().scrollLeft, { timeout: 10_000 })
      .toBeGreaterThan(0);
    const playing = timelineEdges();
    expect(Math.abs(playing.line - playing.center)).toBeLessThan(6);
  });

  // #1507: a swipe released while moving flings on, as a native scroll
  // does, even from the start, where it scrubs by hand.
  test("a swipe from the start flings on after release", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    await userEvent.keyboard("{Escape}");
    const scroll = centerOf(".timeline-scroll");
    const y = centerOf(".clip-card").y;
    await drag({ x: scroll.x + 60, y }, { x: scroll.x + 20, y }, 0, 150);
    const rested = await settledPlayheadQ();
    expect(rested).toBeGreaterThan(0);
    // The same swipe, lifted while moving, carries the playhead on.
    const from = { x: scroll.x + 60, y };
    const to = { x: scroll.x + 20, y };
    const restore = paceSwipe(from, to);
    try {
      await drag(from, to);
    } finally {
      restore();
    }
    const flung = await settledPlayheadQ();
    expect(flung - rested).toBeGreaterThan(rested * 1.5);
  });

  // #1507: a finger on the ruler doesn't seek as it touches down. A tap
  // seeks when it lifts, and a drag scrubs as the timeline scrolls: the
  // timeline follows the finger.
  test("a tap on the ruler seeks on lifting, and a drag scrubs as a swipe does", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    await userEvent.keyboard("{Escape}");
    const ruler = boxOf(".ruler-row__content--interactive");
    // Above the loop strip along the ruler's bottom.
    const y = ruler.top + ruler.height / 4;
    const start = timelineEdges();
    // Clear of the label resize handle, which straddles the labels' edge.
    const at = { x: boxOf(".label-resize-handle").right + 20, y };
    await touch("touchStart", [at]);
    await wait(150);
    expect(Math.abs(timelineEdges().line - start.line)).toBeLessThan(1);
    await touch("touchEnd", []);
    await expect
      .poll(() => Math.abs(timelineEdges().line - at.x))
      .toBeLessThan(4);

    // A drag from far off moves the playhead the way the finger moved the
    // timeline, from where it was rather than from the touch.
    // Measured in the timeline's own pixels, wherever it scrolled.
    const timelineX = ({ line, scrollLeft }: typeof start) => line + scrollLeft;
    const tapped = timelineX(timelineEdges());
    const view = boxOf(".timeline-scroll");
    const from = { x: view.right - 30, y };
    await drag(from, { x: from.x - 40, y }, 0, 150);
    await settledPlayheadQ();
    const moved = timelineX(timelineEdges()) - tapped;
    expect(moved).toBeGreaterThan(30);
    expect(moved).toBeLessThan(50);
  });

  // The lanes show from the labels' edge, so the Audio row's waveform starts
  // there too (#1194).
  test("the Audio row's waveform reaches the labels' edge when scrolled", async () => {
    await usePhone();
    await renderApp();
    await addClip(AUDIO_VIDEO);
    const canvas = () =>
      document.querySelector("[data-audio-row] .waveform__canvas");
    await expect
      .poll(() => isVisible(canvas()), { timeout: 30_000 })
      .toBe(true);
    // Two seconds in: the center playhead sits inside the clip.
    query(".timeline-scroll").scrollLeft = 160;
    // Within the lane's 1px border.
    await expect
      .poll(() => {
        const canvasBox = canvas()?.getBoundingClientRect();
        const labelBox = boxOf("[data-audio-row] .track-label");
        return (
          (canvasBox?.x ?? Number.POSITIVE_INFINITY) -
          (labelBox.x + labelBox.width)
        );
      })
      .toBeLessThanOrEqual(1);
  });

  test("pinching zooms the timeline", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    const before = boxOf(".clip-card").width;
    const { x, y } = centerOf(".timeline-scroll");
    await touch("touchStart", [
      { x: x - 30, y },
      { x: x + 30, y },
    ]);
    for (let step = 1; step <= 10; step += 1) {
      await touch("touchMove", [
        { x: x - 30 - step * 6, y },
        { x: x + 30 + step * 6, y },
      ]);
    }
    await touch("touchEnd", []);
    await expect
      .poll(() => boxOf(".clip-card").width)
      .toBeGreaterThan(before * 1.5);
  });

  test("lifting one finger of a pinch ends the zoom, and the other doesn't scrub", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    await callZvid("set_playhead", { beats: 2 });
    const before = await settledPlayheadQ();
    expect(before).toBe(2);
    const width = boxOf(".clip-card").width;
    const { x, y } = centerOf(".timeline-scroll");
    await touch("touchStart", [
      { x: x - 30, y },
      { x: x + 30, y },
    ]);
    for (let step = 1; step <= 10; step += 1) {
      await touch("touchMove", [
        { x: x - 30 - step * 6, y },
        { x: x + 30 + step * 6, y },
      ]);
    }
    const left = { x: x - 90, y };
    await liftSecondFinger({ x: x + 90, y });
    await expect
      .poll(async () => (await callZvid("get_session")).undo)
      .toBe("Zoom timeline");
    const zoomed = boxOf(".clip-card").width;
    expect(zoomed).toBeGreaterThan(width * 1.5);

    await moveFinger(left, { x: left.x + 120, y }, 12);
    await wait(200);
    await touch("touchEnd", []);
    expect(await settledPlayheadQ()).toBe(before);
    expect(boxOf(".clip-card").width).toBe(zoomed);

    // The whole pinch is one step: undoing it leaves the edit before it.
    await callZvid("undo");
    await expect.poll(() => boxOf(".clip-card").width).toBeCloseTo(width, 0);
    expect((await callZvid("get_session")).undo).not.toBe("Zoom timeline");
  });

  test("deleting a later clip while playing plays on from where it was", async () => {
    await usePhone();
    await renderApp();
    // Long enough to play through the test on a slow machine.
    for (const [startBeats, durationBeats] of [
      [0, 400],
      [400, 4],
    ]) {
      await callZvid("add_clip", {
        kind: "fill",
        layerId: "1",
        startBeats,
        durationBeats,
      });
    }
    // Adding the later clip selected it.
    await expect
      .poll(async () => (await callZvid("get_session")).clips.length)
      .toBe(2);
    const toolbar = await findByRole("toolbar", "Clip actions");
    const remove = await findByRole("button", "Delete", { root: toolbar });
    await tap(await findByRole("button", "Play", { exact: true }));
    await expect.poll(playheadQ).toBeGreaterThan(1);

    const before = playheadQ();
    await tap(remove);
    await expect
      .poll(async () => (await callZvid("get_session")).clips.length)
      .toBe(1);
    const { clips, isPlaying, playheadBeats } = await callZvid("get_session");
    expect(clips[0].startBeats).toBe(0);
    expect(isPlaying).toBe(true);
    expect(playheadBeats).toBeGreaterThanOrEqual(before);
    // It didn't jump to where the deleted clip was.
    expect(playheadBeats).toBeLessThan(400);
    await expect.poll(playheadQ).toBeGreaterThan(playheadBeats + 1);
  });

  // #1789: deleting the last clip shortens the timeline, so the browser
  // moves the scroll back by itself. That isn't a swipe.
  describe("an edit that shortens the timeline", () => {
    // Two clips end to end; returns the second.
    const addFills = async () => {
      const add = async (startBeats: number, durationBeats: number) =>
        (
          await callZvid("add_clip", {
            kind: "fill",
            layerId: "1",
            startBeats,
            durationBeats,
          })
        ).clip;
      await add(0, 16);
      const last = await add(16, 100);
      await expect.poll(clipCount).toBe(2);
      return last;
    };
    // Long enough for a scroll taken for a swipe to settle.
    const playheadBeats = async () => {
      await settledPlayheadQ();
      await wait(200);
      return (await callZvid("get_session")).playheadBeats;
    };
    const offCenter = () => {
      const { line, center } = timelineEdges();
      return Math.abs(line - center);
    };

    test("leaves the playhead alone, and so do undo and redo", async () => {
      await usePhone();
      await renderApp();
      await addFills();
      await callZvid("set_playhead", { beats: 108 });
      await expect.poll(offCenter).toBeLessThan(4);

      // Adding the last clip selected it.
      const toolbar = await findByRole("toolbar", "Clip actions");
      const width = query(".timeline-scroll").scrollWidth;
      await tap(await findByRole("button", "Delete", { root: toolbar }));
      await expect.poll(clipCount).toBe(1);
      expect(query(".timeline-scroll").scrollWidth).toBeLessThan(width);
      expect(await playheadBeats()).toBe(108);

      await callZvid("undo");
      await expect.poll(clipCount).toBe(2);
      expect(await playheadBeats()).toBe(108);
      // There is room to center it again.
      await expect.poll(offCenter).toBeLessThan(4);

      await callZvid("redo");
      await expect.poll(clipCount).toBe(1);
      expect(await playheadBeats()).toBe(108);

      // Nothing is left out here but the playhead, so moving it back
      // shortens the timeline too.
      await callZvid("set_playhead", { beats: 100 });
      expect(await playheadBeats()).toBe(100);
    });

    // #1809: the timeline still reaches a playhead left past its end.
    test("keeps the playhead centered, and a swipe moves it as far as the finger", async () => {
      await usePhone();
      await renderApp();
      const last = await addFills();
      await callZvid("set_playhead", { beats: 108 });
      await expect.poll(offCenter).toBeLessThan(4);
      const labels = timelineEdges().labels;
      // Rests before lifting, so it doesn't fling on.
      const swipedBeats = async (dx: number) => {
        const before = await playheadBeats();
        const { x } = centerOf(".timeline-scroll");
        const y = laneMiddleY();
        await drag({ x: x - dx / 2, y }, { x: x + dx / 2, y }, 0, 200);
        return (await playheadBeats()) - before;
      };
      const unshortened = await swipedBeats(56);
      expect(unshortened).toBeLessThan(-0.5);
      await callZvid("set_playhead", { beats: 108 });

      await callZvid("delete_clip", { clipId: last.id });
      await expect.poll(clipCount).toBe(1);
      expect(await playheadBeats()).toBe(108);
      expect(offCenter()).toBeLessThan(4);
      // The labels, ruler and lanes are in view, up to the playhead.
      expect(timelineEdges().labels).toBeCloseTo(labels, 0);
      const { center } = timelineEdges();
      for (const selector of [
        ".ruler-row__content--interactive",
        '[data-timeline-lane-id="1"]',
      ]) {
        const box = boxOf(selector);
        expect(box.left).toBeLessThan(labels + 1);
        expect(box.right).toBeGreaterThan(center - 4);
      }

      expect(Math.abs((await swipedBeats(56)) - unshortened)).toBeLessThan(0.3);
      expect(offCenter()).toBeLessThan(4);
      // It can go forward again, but no further than it was left.
      await swipedBeats(-120);
      expect(Math.abs((await playheadBeats()) - 108)).toBeLessThan(0.1);
      expect(offCenter()).toBeLessThan(4);

      // Back among the clips, the timeline ends where it would have.
      const width = query(".timeline-scroll").scrollWidth;
      await callZvid("set_playhead", { beats: 8 });
      await expect
        .poll(() => query(".timeline-scroll").scrollWidth)
        .toBeLessThan(width);
    });

    test("leaves the playhead alone after a swipe", async () => {
      await usePhone();
      await renderApp();
      await addFills();
      await callZvid("set_playhead", { beats: 106 });
      await expect.poll(offCenter).toBeLessThan(4);
      const { x } = centerOf(".timeline-scroll");
      const y = laneMiddleY();
      await drag({ x: x + 40, y }, { x: x - 16, y }, 0, 200);
      const swiped = await playheadBeats();
      expect(swiped).toBeGreaterThan(106);

      await callZvid("undo");
      await expect.poll(clipCount).toBe(1);
      expect(await playheadBeats()).toBe(swiped);
    });

    test("doesn't pause playback", async () => {
      await usePhone();
      await renderApp();
      const last = await addFills();
      await callZvid("play", { fromBeats: 56 });
      await expect.poll(playheadQ).toBeGreaterThan(56);

      // Playback goes on to where the clips ended when it started.
      const { scrollWidth } = query(".timeline-scroll");
      const before = (await callZvid("get_session")).playheadBeats;
      await callZvid("delete_clip", { clipId: last.id });
      await expect
        .poll(() => query(".timeline-scroll").scrollWidth)
        .toBeLessThan(scrollWidth);
      // Long enough for the scroll event to land.
      await wait(200);
      const after = await callZvid("get_session");
      expect(after.isPlaying).toBe(true);
      expect(after.playheadBeats).toBeGreaterThan(before);
      // The timeline grows with it, a bar at a time.
      await expect.poll(playheadQ).toBeGreaterThan(before + 6);
      await expect.poll(offCenter).toBeLessThan(4);
    });
  });

  test("dragging a source clip's right handle trims it and leaves the playhead alone", async () => {
    await usePhone();
    await renderApp();
    await callZvid("import_media", { url: VIDEO, name: "pattern.mp4" });
    await expect
      .poll(() => isVisible(document.querySelector(".source-span")))
      .toBe(true);
    const duration = async () =>
      (await callZvid("get_session")).sourceClips[0].durationBeats;
    expect(await duration()).toBe(8);
    const before = await settledPlayheadQ();
    const handle = centerOf(".source-span__handle--end");
    // Two beats at the default zoom.
    await drag(handle, { x: handle.x - 56, y: handle.y }, 0, 200);
    await expect.poll(duration).toBe(6);
    expect(await settledPlayheadQ()).toBe(before);
  });

  test("a tap shows the selection toolbar and Split cuts at the center", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    const scroll = centerOf(".timeline-scroll");
    const y = centerOf(".clip-card").y;
    await drag({ x: scroll.x + 60, y }, { x: scroll.x - 60, y });
    await expect.poll(playheadQ).toBeGreaterThan(1);
    await tap(query(".clip-card__body"));
    const toolbar = await findByRole("toolbar", "Clip actions");
    await click("button", "Split at playhead", { root: toolbar });
    await expect.poll(clipCount).toBe(2);
    // Tapping empty space drops the selection and the toolbar.
    const lane = boxOf('[data-timeline-lane-id="1"]');
    await hold({ x: scroll.x * 2 - 8, y: lane.y + lane.height - 6 }, 50);
    await expect.poll(() => isVisible(toolbar)).toBe(false);
  });

  test("a long press opens the clip menu as a sheet; hold and drag moves", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    const clip = centerOf(".clip-card");
    await hold(clip);
    const sheet = await findByRole("menu", "Clip actions");
    await findByRole("menuitem", "Duplicate", { root: sheet });
    await click("button", "Close menu");
    await expect.poll(() => isVisible(sheet)).toBe(false);

    const before = boxOf(".clip-card");
    await drag(clip, { x: clip.x + 80, y: clip.y }, 600);
    await expect
      .poll(() => boxOf(".clip-card").x)
      .toBeGreaterThan(before.x + 40);
  });

  test("a held selection drags onto another layer and keeps following", async () => {
    await usePhone();
    await renderApp();
    await addLayers(2);
    const laneIds = Array.from(
      document.querySelectorAll<HTMLElement>("[data-timeline-lane-id]"),
      (lane) => lane.dataset.timelineLaneId ?? "",
    );
    const laneOf = () =>
      selection()?.closest<HTMLElement>("[data-timeline-lane-id]")?.dataset
        .timelineLaneId;
    const lane = boxOf(`[data-timeline-lane-id="${laneIds[0]}"]`);
    const y = lane.y + lane.height / 2;
    await drag({ x: lane.x + 60, y }, { x: lane.x + 200, y }, 600);
    await expect.poll(laneOf).toBe(laneIds[0]);

    const from = { x: lane.x + 130, y };
    const to = {
      x: from.x,
      y: centerOf(`[data-timeline-lane-id="${laneIds[2]}"]`).y,
    };
    await drag(from, to, 600);
    await expect.poll(laneOf).toBe(laneIds[2]);
  });

  // The card renders in the other layer's row mid-drag, which detaches the
  // element the finger went down on (#1799).
  test("a held clip drags onto another layer and back, in one undo step", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    await addLayers(2);
    query(".timeline-scroll").scrollTop = 0;
    const laneIds = Array.from(
      document.querySelectorAll<HTMLElement>("[data-timeline-lane-id]"),
      (lane) => lane.dataset.timelineLaneId ?? "",
    );
    const laneOf = () =>
      query(".clip-card").closest<HTMLElement>("[data-timeline-lane-id]")
        ?.dataset.timelineLaneId;
    const from = centerOf(".clip-card");
    const laneY = (index: number) =>
      centerOf(`[data-timeline-lane-id="${laneIds[index]}"]`).y;
    const second = { x: from.x, y: laneY(1) };
    const third = { x: from.x, y: laneY(2) };
    const start = await settledPlayheadQ();
    const undoBefore = (await callZvid("get_session")).undo;
    let cancels = 0;
    const onCancel = () => {
      cancels += 1;
    };
    window.addEventListener("pointercancel", onCancel);
    try {
      await touch("touchStart", [from]);
      await expect
        .poll(() => document.querySelector(".clip-card--lifted"))
        .not.toBeNull();
      await moveFinger(from, second, 12);
      await expect.poll(laneOf).toBe(laneIds[1]);
      // It keeps following, still lifted, after its card changed rows.
      await moveFinger(second, third, 12);
      await expect.poll(laneOf).toBe(laneIds[2]);
      await moveFinger(third, second, 12);
      await expect.poll(laneOf).toBe(laneIds[1]);
      await moveFinger(second, { x: second.x, y: second.y + 2 }, 2);
      expect(document.querySelector(".clip-card--lifted")).not.toBeNull();
    } finally {
      await touch("touchEnd", []);
      window.removeEventListener("pointercancel", onCancel);
    }
    expect(cancels).toBe(0);
    await expect
      .poll(() => document.querySelector(".clip-card--lifted"))
      .toBeNull();
    expect(laneOf()).toBe(laneIds[1]);
    expect(query(".timeline-scroll").scrollTop).toBe(0);
    expect(playheadQ()).toBe(start);
    expect(visibleByRole("menuitem", "Duplicate")).toHaveLength(0);

    await callZvid("undo");
    await expect.poll(laneOf).toBe(laneIds[0]);
    expect((await callZvid("get_session")).undo).toBe(undoBefore);
  });

  // #1179: a swipe on empty lane space scrolls, so a hold starts a selection.
  test("a long press and drag on empty lane space selects a range", async () => {
    await usePhone();
    await renderApp();
    const scroll = centerOf(".timeline-scroll");
    const y = laneMiddleY();

    // A plain swipe still scrubs and draws nothing.
    await drag({ x: scroll.x + 60, y }, { x: scroll.x - 60, y });
    await expect.poll(playheadQ).toBeGreaterThan(1);
    expect(selection()).toBeNull();

    const before = await settledPlayheadQ();
    await drag({ x: scroll.x, y }, { x: scroll.x + 120, y }, 600);
    await expect.poll(() => isVisible(selection())).toBe(true);
    const toolbar = await findByRole("toolbar", "Selection actions");
    // The hold drew instead of scrolling, so the playhead stayed put.
    expect(playheadQ()).toBe(before);
    const drawn = boxOf(".timeline-selection");
    expect(drawn.width).toBeGreaterThan(80);

    // The end handle has a 44px target and stretches the selection.
    const end = (
      await findByRole("button", "Resize selection end")
    ).getBoundingClientRect();
    expect(end.width).toBe(44);
    const endAt = { x: end.x + end.width / 2, y: end.y + end.height / 2 };
    await drag(endAt, { x: endAt.x + 60, y: endAt.y });
    await expect
      .poll(() => boxOf(".timeline-selection").width)
      .toBeGreaterThan(drawn.width + 30);

    // A swipe keeps it; a tap on it opens its menu as a sheet. The swipe
    // rests before lifting: a fling can carry the selection's center off the
    // right edge of the screen, where the tap would land on nothing (#1609).
    await drag({ x: scroll.x - 40, y }, { x: scroll.x + 40, y }, 0, 200);
    await settledPlayheadQ();
    expect(isVisible(selection())).toBe(true);
    const fill = await findByRole("button", "Insert Fill Clip", {
      root: toolbar,
    });
    expect(fill.matches(":disabled")).toBe(false);
    await tap(query(".timeline-selection"));
    const sheet = await findByRole("menu", "Selection actions");
    await findByRole("menuitem", "Insert Track", { root: sheet });
    await click("menuitem", "Insert Fill Clip", { root: sheet });
    await expect.poll(() => isVisible(sheet)).toBe(false);
    await expect.poll(clipCount).toBe(1);
  });

  test("tapping elsewhere clears a lane selection", async () => {
    await usePhone();
    await renderApp();
    const scroll = centerOf(".timeline-scroll");
    const y = laneMiddleY();
    await drag({ x: scroll.x, y }, { x: scroll.x + 80, y }, 600);
    await expect.poll(() => isVisible(selection())).toBe(true);
    await hold({ x: scroll.x + 150, y }, 50);
    await expect.poll(selection).toBeNull();
    expect(visibleByRole("toolbar", "Selection actions")).toEqual([]);
  });

  // #1255: the transport's Loop button loops the selection and drops it.
  test("Loop loops a lane selection and clears it, else a bar from the playhead", async () => {
    await usePhone();
    await renderApp();
    const scroll = centerOf(".timeline-scroll");
    const y = laneMiddleY();
    await drag({ x: scroll.x, y }, { x: scroll.x + 120, y }, 600);
    await expect.poll(() => isVisible(selection())).toBe(true);
    const drawn = boxOf(".timeline-selection");

    const loop = await findByRole("button", "Loop");
    await tap(loop);
    await expect.poll(selection).toBeNull();
    expect(loop.getAttribute("aria-pressed")).toBe("true");
    const looped = boxOf(".loop-overlay");
    expect(Math.abs(looped.left - drawn.left)).toBeLessThan(1);
    expect(Math.abs(looped.width - drawn.width)).toBeLessThan(1);

    // Tapping it again drops the loop.
    await tap(loop);
    await expect.poll(() => document.querySelector(".loop-overlay")).toBeNull();

    // With nothing selected, it loops one bar from the playhead, snapped to
    // the grid (#1295): not from the start of the playhead's bar. The swipe
    // stops before it lifts, or the Loop tap would only stop its fling.
    await drag({ x: scroll.x + 100, y }, { x: scroll.x - 70, y }, 0, 200);
    await settledPlayheadQ();
    await tap(loop);
    await expect.poll(() => isVisible(query(".loop-overlay"))).toBe(true);
    const bar = boxOf(".loop-overlay");
    const playhead = centerOf(".timeline-playhead-marker").x;
    const cell = gridCellPx(query('[data-timeline-lane-id="1"]'));
    expect(Math.abs(bar.left - playhead)).toBeLessThan(cell);
  });

  test("a double tap on empty lane space selects grid cells at least 64px wide", async () => {
    await usePhone();
    await renderApp();
    const scroll = centerOf(".timeline-scroll");
    const lane = query('[data-timeline-lane-id="1"]');
    const laneBox = lane.getBoundingClientRect();
    const y = laneMiddleY();
    const at = { x: scroll.x + 30, y };

    // A single tap still selects nothing.
    const before = await settledPlayheadQ();
    await hold(at, 30);
    await wait(400);
    expect(selection()).toBeNull();

    await hold(at, 30);
    await wait(80);
    await hold(at, 30);
    await expect.poll(() => isVisible(selection())).toBe(true);
    await findByRole("toolbar", "Selection actions");
    // The taps didn't scroll or scrub.
    expect(playheadQ()).toBe(before);

    // The fewest whole cells of the finest grid drawn that make 64px, so both
    // handles stay reachable (#1214), starting on a grid line.
    const cellPx = gridCellPx(lane);
    const box = boxOf(".timeline-selection");
    // Measured from the lane's padding edge, where the grid starts.
    const left = Number.parseFloat(query(".timeline-selection").style.left);
    expect(box.width).toBeCloseTo(Math.ceil(64 / cellPx - 1e-6) * cellPx, 0);
    expect(box.width).toBeGreaterThanOrEqual(63.5);
    expect(Math.abs(left / cellPx - Math.round(left / cellPx))).toBeLessThan(
      0.05,
    );
    expect(left).toBeLessThanOrEqual(at.x - laneBox.x + 1);
    expect(left + box.width).toBeGreaterThan(at.x - laneBox.x - 1);

    // The two handles' touch targets don't overlap, and the middle of the
    // selection belongs to neither.
    const start = (
      await findByRole("button", "Resize selection start")
    ).getBoundingClientRect();
    const end = (
      await findByRole("button", "Resize selection end")
    ).getBoundingClientRect();
    expect(start.x + start.width).toBeLessThanOrEqual(end.x + 0.5);
    const middle = document
      .elementFromPoint(box.x + box.width / 2, y)
      ?.closest(".timeline-selection__handle");
    expect(middle ? "handle" : "body").toBe("body");
  });

  test("a selected clip shows its trim handles, and dragging one trims it", async () => {
    await usePhone();
    await renderApp();
    await addClip();
    const start = query(".clip-card__handle--start");
    // Until the clip is selected its edges belong to the swipe.
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.querySelectorAll(".clip-card--selected").length)
      .toBe(0);
    await expect.poll(() => getComputedStyle(start).opacity).toBe("0");
    expect(getComputedStyle(start).pointerEvents).toBe("none");
    await tap(query(".clip-card__body"));
    await expect
      .poll(() => getComputedStyle(query(".clip-card__handle--start")).opacity)
      .toBe("1");
    const toolbar = await findByRole("toolbar", "Clip actions");
    expect(toolbar.textContent).not.toContain("Trim");

    const before = boxOf(".clip-card");
    const handle = centerOf(".clip-card__handle--start");
    await drag(handle, { x: handle.x + 60, y: handle.y });
    await expect
      .poll(() => boxOf(".clip-card").x)
      .toBeGreaterThan(before.x + 30);
  });
});

describe(`${Timeline.name} on a tablet`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  test("a double tap on empty lane space selects a grid cell", async () => {
    await useTablet();
    await renderApp();
    const lane = query('[data-timeline-lane-id="1"]');
    const laneBox = lane.getBoundingClientRect();
    const at = { x: laneBox.x + 150, y: laneBox.y + 20 };

    await hold(at, 30);
    await wait(80);
    await hold(at, 30);
    await expect
      .poll(() => lane.querySelectorAll(".timeline-selection").length)
      .toBe(1);
    const cellPx = gridCellPx(lane);
    // Whole cells at least 64px wide (#1214).
    expect(
      query(
        '[data-timeline-lane-id="1"] .timeline-selection',
      ).getBoundingClientRect().width,
    ).toBeCloseTo(Math.ceil(64 / cellPx - 1e-6) * cellPx, 0);
  });
});
