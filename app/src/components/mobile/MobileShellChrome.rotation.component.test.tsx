import { describe, expect, test } from "vitest";
import { callZvid } from "../../component-test/control.ts";
import {
  PHONE_LANDSCAPE_VIEWPORT,
  PHONE_VIEWPORT,
  setViewport,
  usePhone,
} from "../../component-test/viewport.ts";
import {
  centerOf,
  drag,
  findByRole,
  isVisible,
  PLAYWRIGHT_TEST_TIMEOUT,
  playheadQ,
  query,
  renderApp,
  settled,
  settledPlayheadQ,
  tap,
  timelineEdges,
  visibleByRole,
} from "../../mobile/phone-app-test-utils.tsx";
import { MobileShellChrome } from "./MobileShellChrome";

// Turning the phone, or an agent's edit, under whatever the phone shell has
// open (#1793): playback, sheets and modes carry on. These mount the whole
// editor, since that state lives across it; they get the e2e specs' time.

// An iPhone 14 on its side, shorter than the Pixel 7.
const SMALL_LANDSCAPE_VIEWPORT = { width: 844, height: 390 } as const;

const shown = (selector: string) => isVisible(document.querySelector(selector));

const shellHas = (name: string) => query(".app-shell").classList.contains(name);

async function rotate(viewport: { width: number; height: number }) {
  await setViewport(viewport);
  await expect
    .poll(() => shellHas("app-shell--phone-landscape"))
    .toBe(viewport.width > viewport.height);
}

async function tapButton(name: string, root: ParentNode = document) {
  await tap(await findByRole("button", name, { exact: true, root }));
}

async function tapTab(name: string) {
  await tapButton(name, await findByRole("navigation", "Editor"));
}

async function openMore(item: string) {
  await tapButton("More");
  await expect.poll(() => shown(".mobile-menu-sheet")).toBe(true);
  await settled(".mobile-menu-sheet");
  await tap(await findByRole("menuitem", item, { exact: true }));
}

async function expectOnScreen(selector: string) {
  await settled(selector);
  await expect
    .poll(() => {
      const box = query(selector).getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        box.left >= -0.5 &&
        box.top >= -0.5 &&
        box.right <= window.innerWidth + 0.5 &&
        box.bottom <= window.innerHeight + 0.5
      );
    })
    .toBe(true);
}

function addFill(durationBeats: number) {
  return callZvid("add_clip", {
    kind: "fill",
    layerId: "1",
    startBeats: 0,
    durationBeats,
  });
}

describe(`${MobileShellChrome.name} on a turned phone`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  test("playback carries on", async () => {
    await usePhone();
    await renderApp();
    // Long enough to play through the test on a slow machine.
    await addFill(400);
    await tapButton("Play");
    await expect.poll(playheadQ).toBeGreaterThan(1);
    const before = playheadQ();
    await rotate(PHONE_LANDSCAPE_VIEWPORT);
    const turned = await callZvid("get_session");
    expect(turned.isPlaying).toBe(true);
    expect(turned.playheadBeats).toBeGreaterThanOrEqual(before);
    await expect.poll(playheadQ).toBeGreaterThan(turned.playheadBeats + 1);
  });

  // #1788: the timeline centers the playhead again at its new width, so a
  // swipe moves it only as far as it would have without turning.
  test.for([
    {
      name: "to landscape",
      from: PHONE_VIEWPORT,
      to: PHONE_LANDSCAPE_VIEWPORT,
    },
    {
      name: "to portrait",
      from: PHONE_LANDSCAPE_VIEWPORT,
      to: PHONE_VIEWPORT,
    },
  ])("the playhead stays centered, turned $name", async ({ from, to }) => {
    await usePhone(from);
    await renderApp();
    await addFill(116);
    const playheadBeats = async (): Promise<number> =>
      (await callZvid("get_session")).playheadBeats;
    const seek = async (beats: number) => {
      await callZvid("set_playhead", { beats });
      await expectCentered();
    };
    const expectCentered = () =>
      expect
        .poll(() => {
          const { line, center } = timelineEdges();
          return Math.abs(line - center);
        })
        .toBeLessThan(4);
    // Rests before lifting, so it doesn't fling on.
    const swipedBeats = async () => {
      const before = await playheadBeats();
      const { x } = centerOf(".timeline-scroll");
      const { y } = centerOf('[data-layer-header-id="1"]');
      await drag({ x: x + 60, y }, { x: x + 4, y }, 0, 150);
      await settledPlayheadQ();
      return (await playheadBeats()) - before;
    };

    await seek(40);
    const unturned = await swipedBeats();
    expect(unturned).toBeGreaterThan(0.5);

    await seek(40);
    await rotate(to);
    await expectCentered();
    expect(await playheadBeats()).toBeCloseTo(40);
    expect(Math.abs((await swipedBeats()) - unturned)).toBeLessThan(0.3);

    // At the end, where the timeline can scroll no further.
    await seek(116);
    await rotate(from);
    await expectCentered();
    expect(await playheadBeats()).toBeCloseTo(116);

    // At the start, the playhead stays at the labels' edge.
    await callZvid("set_playhead", { beats: 0 });
    await rotate(to);
    await expect
      .poll(() => {
        const { line, labels } = timelineEdges();
        return Math.abs(line - labels);
      })
      .toBeLessThan(4);
    expect(timelineEdges().scrollLeft).toBe(0);
    expect(await playheadBeats()).toBe(0);
  });

  test("More's Edit submenu stays open and fits", async () => {
    await usePhone();
    await renderApp();
    await addFill(8);
    await openMore("Edit");
    const undo = () =>
      visibleByRole("menuitem", /^Undo /, {
        root: query(".mobile-menu-sheet"),
      }).length;
    await expect.poll(undo).toBe(1);
    await rotate(SMALL_LANDSCAPE_VIEWPORT);
    await expectOnScreen(".mobile-menu-sheet");
    expect(undo()).toBe(1);
  });

  test("the Media sheet stays open and fits", async () => {
    await usePhone();
    await renderApp();
    await tapTab("Media");
    await findByRole("button", "Camera roll");
    await rotate(SMALL_LANDSCAPE_VIEWPORT);
    await expectOnScreen(".media-drawer");
    await findByRole("button", "Camera roll");
    await tapButton("Close media");
    await expect
      .poll(() => visibleByRole("button", "Camera roll").length)
      .toBe(0);
  });

  test("the half-height FX sheet stays open and fits", async () => {
    await usePhone();
    await renderApp();
    await tapTab("FX");
    await expect.poll(() => shown(".fx-panel")).toBe(true);
    await settled(".fx-panel");
    await rotate(SMALL_LANDSCAPE_VIEWPORT);
    await expectOnScreen(".fx-panel");
    expect(shellHas("app-shell--fx-half")).toBe(true);
    await tapButton("Close FX");
    await expect.poll(() => shown(".fx-panel")).toBe(false);
  });

  test("Reorder Layers keeps its grips until Done Reordering", async () => {
    await usePhone();
    await renderApp();
    await openMore("Reorder Layers");
    await expect.poll(() => shown(".track-label__grip")).toBe(true);
    await rotate(PHONE_LANDSCAPE_VIEWPORT);
    expect(shellHas("app-shell--reordering")).toBe(true);
    expect(shown(".track-label__grip")).toBe(true);
    await rotate(PHONE_VIEWPORT);
    expect(shown(".track-label__grip")).toBe(true);
    await openMore("Done Reordering");
    await expect.poll(() => shellHas("app-shell--reordering")).toBe(false);
    await expect.poll(() => shown(".track-label__grip")).toBe(false);
  });
});

describe(`${MobileShellChrome.name} under an agent's edits`, {
  timeout: PLAYWRIGHT_TEST_TIMEOUT,
}, () => {
  // Vitest fails the run on any uncaught page error.
  test("the FX sheet falls back to the layer when its clip is deleted", async () => {
    await usePhone();
    await renderApp();
    const { clip } = await addFill(8);
    await tapTab("FX");
    const title = () =>
      document.querySelector(".mobile-sheet-header__title")?.textContent;
    await expect.poll(title).toBe("Clip Fill Effects (Layer 1)");
    await settled(".fx-panel");
    await callZvid("delete_clip", { clipId: clip.id });
    await expect.poll(title).toBe("Layer 1 Effects");
    expect(shown(".fx-panel")).toBe(true);
    expect(shellHas("app-shell--fx-closing")).toBe(false);
  });
});
