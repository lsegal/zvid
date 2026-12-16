import {
  centeredScrollLeft,
  centerPlayheadQ,
  type FingerSample,
  flingStep,
  MIN_FLING_VELOCITY,
  swipePlayheadQ,
} from "../mobile/timeline-touch.ts";
import type { PlayheadSignal } from "../playhead-signal";

// While a swipe scrubs, the playhead commits to React state this often; the
// signal (and so the playhead line and readouts) follows every frame.
const SCRUB_COMMIT_INTERVAL_MS = 60;
// A scroll this long after the last one has settled, for browsers without
// the scrollend event.
const SCROLL_SETTLE_MS = 140;

// Marks the scroller at its start, where it only pans vertically (see
// mobile-shell.css) and a sideways swipe scrubs by hand instead.
export function markAtStart(scroll: HTMLElement) {
  scroll.toggleAttribute("data-at-start", scroll.scrollLeft < 0.5);
}

// The furthest the scroller can scroll sideways.
function maxScrollLeft(scroll: HTMLElement) {
  return Math.max(0, scroll.scrollWidth - scroll.clientWidth);
}

// What the hook keeps across renders, read by the scroller's listeners.
export type CenterPlayheadRefs = {
  playheadSignal: PlayheadSignal;
  playheadQRef: { current: number };
  setPlayheadQ: (playheadQ: number) => void;
  playbackOriginRef: { current: number };
  // The scroll the hook last set or a swipe last reached.
  appliedLeftRef: { current: number | null };
  scrubbingRef: { current: boolean };
  geometryRef: { current: { labelWidth: number; quarterPx: number } };
  seekRef: {
    current: { totalQuarters: number; seekTo: (playheadQ: number) => void };
  };
  playbackRef: {
    current: { isPlaying: boolean; setIsPlaying: (playing: boolean) => void };
  };
  zoomRef: {
    current: {
      resolvedZoom: number;
      updateZoomDraft: (zoom: number | null) => void;
      flushZoomDraft: (label?: string) => void;
    };
  };
  centerRef: { current: () => void };
};

// A finger that touched down on the ruler, or with the timeline at its
// start. Once it moves sideways, it scrubs by hand.
export type CenterPlayheadSwipe = {
  x: number;
  y: number;
  dx: number;
  startQ: number;
  startMs: number;
  sideways: boolean;
  onRuler: boolean;
  // It touched down to stop a fling, so lifting it doesn't seek.
  stoppedFling: boolean;
  samples: FingerSample[];
};

// The scroller's listeners' state while the hook is enabled.
export type CenterPlayheadSession = CenterPlayheadRefs & {
  scroll: HTMLElement;
  settleTimer: number;
  lastCommit: number;
  pinch: { distance: number; zoom: number } | null;
  swipe: CenterPlayheadSwipe | null;
  // The animation frame of a released scrub flinging on.
  flingFrame: number | null;
  viewWidth: number;
};

export function createCenterPlayheadSession(
  scroll: HTMLElement,
  refs: CenterPlayheadRefs,
): CenterPlayheadSession {
  return {
    ...refs,
    scroll,
    settleTimer: 0,
    lastCommit: 0,
    pinch: null,
    swipe: null,
    flingFrame: null,
    viewWidth: scroll.clientWidth,
  };
}

function scrollGeometry(s: CenterPlayheadSession) {
  return { ...s.geometryRef.current, clientWidth: s.scroll.clientWidth };
}

function commit(s: CenterPlayheadSession, q: number) {
  s.lastCommit = performance.now();
  s.setPlayheadQ(q);
  s.playbackOriginRef.current = q;
}

// Moves the playhead with a scrub, committing it to React state now and
// then.
function scrubTo(s: CenterPlayheadSession, q: number) {
  s.playheadQRef.current = q;
  s.playheadSignal.set(q);
}

function commitIfDue(s: CenterPlayheadSession, q: number) {
  if (performance.now() - s.lastCommit >= SCRUB_COMMIT_INTERVAL_MS) {
    commit(s, q);
  }
}

export function settle(s: CenterPlayheadSession) {
  window.clearTimeout(s.settleTimer);
  if (!s.scrubbingRef.current) {
    return;
  }
  s.scrubbingRef.current = false;
  commit(s, s.playheadSignal.get());
}

// A scrub starts: playback pauses first.
export function startScrub(s: CenterPlayheadSession) {
  s.scrubbingRef.current = true;
  if (s.playbackRef.current.isPlaying) {
    s.playbackRef.current.setIsPlaying(false);
  }
}

// Whether a scroll is the hook's own, or the browser's when the timeline
// got shorter, rather than a swipe.
function isAppliedScroll(s: CenterPlayheadSession, applied: number | null) {
  return (
    !s.scrubbingRef.current &&
    applied !== null &&
    Math.abs(s.scroll.scrollLeft - applied) < 1
  );
}

export function handleScroll(s: CenterPlayheadSession) {
  markAtStart(s.scroll);
  // The browser can report its scroll for a new width before the observer
  // does.
  if (s.swipe?.sideways || s.flingFrame !== null || followWidth(s)) {
    return;
  }
  const applied = s.appliedLeftRef.current;
  if (isAppliedScroll(s, applied)) {
    return;
  }
  const maxLeft = maxScrollLeft(s.scroll);
  // Capped, since Safari scrolls past the end and bounces back.
  s.appliedLeftRef.current = Math.min(s.scroll.scrollLeft, maxLeft);
  // The timeline got too short for the last scroll, as when its last clip
  // is deleted, so the browser moved it back. The playhead stays.
  if (applied !== null && applied > maxLeft + 0.5) {
    return;
  }
  if (!s.scrubbingRef.current) {
    startScrub(s);
  }
  const q = centerPlayheadQ(s.scroll.scrollLeft, scrollGeometry(s));
  scrubTo(s, q);
  commitIfDue(s, q);
  window.clearTimeout(s.settleTimer);
  s.settleTimer = window.setTimeout(() => settle(s), SCROLL_SETTLE_MS);
}

// Scrubs to where a swipe `dx` px long from `startQ` reaches, as though the
// timeline could scroll past its start (swipePlayheadQ).
export function scrubBy(s: CenterPlayheadSession, startQ: number, dx: number) {
  const geometry = scrollGeometry(s);
  const q = swipePlayheadQ(startQ, dx, maxScrollLeft(s.scroll), geometry);
  scrubTo(s, q);
  s.scroll.scrollLeft = centeredScrollLeft(q, geometry);
  s.appliedLeftRef.current = s.scroll.scrollLeft;
  commitIfDue(s, q);
  return q;
}

// Centers the playhead again when the view's width changes, as when the
// phone turns, so the next swipe starts from it. Returns whether it did
// change. A fling centers on its next frame.
export function followWidth(s: CenterPlayheadSession) {
  if (s.scroll.clientWidth === s.viewWidth) {
    return false;
  }
  s.viewWidth = s.scroll.clientWidth;
  if (s.swipe?.sideways) {
    scrubBy(s, s.swipe.startQ, s.swipe.dx);
  } else if (s.flingFrame === null) {
    settle(s);
    s.centerRef.current();
  }
  return true;
}

export function stopFling(s: CenterPlayheadSession) {
  if (s.flingFrame === null) {
    return false;
  }
  window.cancelAnimationFrame(s.flingFrame);
  s.flingFrame = null;
  settle(s);
  return true;
}

// A released scrub carries on at the finger's speed, slowing as a scroll
// does, until it stops or reaches either end.
export function fling(
  s: CenterPlayheadSession,
  startQ: number,
  releaseDx: number,
  releaseVelocity: number,
) {
  let dx = releaseDx;
  let velocity = releaseVelocity;
  let lastQ = s.playheadSignal.get();
  let lastMs: number | null = null;
  const step = (nowMs: number) => {
    const frame = flingStep(
      velocity,
      lastMs === null ? 1000 / 60 : Math.max(0, nowMs - lastMs),
    );
    lastMs = nowMs;
    velocity = frame.velocity;
    dx += frame.distance;
    const q = scrubBy(s, startQ, dx);
    if (Math.abs(velocity) < MIN_FLING_VELOCITY || Math.abs(q - lastQ) < 1e-9) {
      s.flingFrame = null;
      settle(s);
      return;
    }
    lastQ = q;
    s.flingFrame = window.requestAnimationFrame(step);
  };
  s.flingFrame = window.requestAnimationFrame(step);
}
