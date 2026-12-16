import {
  getTimelinePointerX,
  pointerToTimelineQ,
} from "../app/timeline-math.ts";
import { clamp } from "../app/util.ts";
import {
  exceedsTouchSlop,
  flingVelocity,
  LONG_PRESS_MS,
  MIN_FLING_VELOCITY,
  pinchZoom,
} from "../mobile/timeline-touch.ts";
import {
  type CenterPlayheadSession,
  type CenterPlayheadSwipe,
  fling,
  scrubBy,
  settle,
  startScrub,
  stopFling,
} from "./useCenterPlayhead-session.ts";

// The ruler, where a finger scrubs by hand at any scroll and a tap seeks,
// apart from its loop strip, which selects a range instead.
const RULER = ".ruler-row__content--interactive";
const LOOP_STRIP = ".ruler-loop-strip";
// The finger samples a release measures its speed from.
const MAX_FINGER_SAMPLES = 8;

// Whether a finger on `target` could pan the timeline sideways: nothing
// between it and the scroller, such as a trim handle, keeps the finger.
function allowsPanX(target: EventTarget | null, scroll: HTMLElement) {
  for (
    let element = target instanceof Element ? target : null;
    element && element !== scroll;
    element = element.parentElement
  ) {
    const { touchAction } = getComputedStyle(element);
    if (
      touchAction !== "auto" &&
      touchAction !== "manipulation" &&
      !touchAction.includes("pan-x")
    ) {
      return false;
    }
  }
  return true;
}

function fingerDistance(touches: TouchList) {
  return Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  );
}

// A tap on the ruler seeks to where the finger lifted.
function seekToTouch(s: CenterPlayheadSession, release: Touch) {
  const { labelWidth, quarterPx } = s.geometryRef.current;
  const { totalQuarters, seekTo } = s.seekRef.current;
  seekTo(
    clamp(
      pointerToTimelineQ(
        getTimelinePointerX(s.scroll, release.clientX),
        s.scroll.scrollLeft,
        labelWidth,
        quarterPx,
      ),
      0,
      totalQuarters,
    ),
  );
}

// A lifted scrub (`release`) flings on at the finger's speed.
function releaseScrub(
  s: CenterPlayheadSession,
  ended: CenterPlayheadSwipe,
  release?: Touch,
) {
  const velocity = release
    ? flingVelocity([
        ...ended.samples,
        { x: release.clientX, timeMs: performance.now() },
      ])
    : 0;
  if (Math.abs(velocity) >= MIN_FLING_VELOCITY) {
    fling(s, ended.startQ, ended.dx, velocity);
  } else {
    settle(s);
  }
}

// Ends the finger's swipe. Lifted (`release`), a scrub flings on and a tap
// on the ruler seeks to it.
function endSwipe(s: CenterPlayheadSession, release?: Touch) {
  const ended = s.swipe;
  s.swipe = null;
  if (!ended) {
    return;
  }
  if (ended.sideways) {
    releaseScrub(s, ended, release);
  } else if (release && ended.onRuler && !ended.stoppedFling) {
    seekToTouch(s, release);
  }
}

function isOnRuler(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  return Boolean(element?.closest(RULER) && !element.closest(LOOP_STRIP));
}

export function handleTouchStart(s: CenterPlayheadSession, event: TouchEvent) {
  const stoppedFling = stopFling(s);
  if (event.touches.length === 2) {
    endSwipe(s);
    s.pinch = {
      distance: fingerDistance(event.touches),
      zoom: s.zoomRef.current.resolvedZoom,
    };
    return;
  }
  if (event.touches.length !== 1) {
    return;
  }
  const onRuler = isOnRuler(event.target);
  const canSwipe =
    onRuler ||
    (s.scroll.scrollLeft < 0.5 && allowsPanX(event.target, s.scroll));
  if (!canSwipe) {
    return;
  }
  const touch = event.touches[0];
  s.swipe = {
    x: touch.clientX,
    y: touch.clientY,
    dx: 0,
    startQ: s.playheadSignal.get(),
    startMs: performance.now(),
    sideways: false,
    onRuler,
    stoppedFling,
    samples: [{ x: touch.clientX, timeMs: performance.now() }],
  };
}

// Whether a swipe that passed the touch slop scrubs. A hold picked up a clip
// or started a selection instead (useTouchClipGestures), or the finger pans
// vertically. The ruler only scrubs.
function swipeScrubs(swipe: CenterPlayheadSwipe, dx: number, dy: number) {
  return (
    swipe.onRuler ||
    (performance.now() - swipe.startMs < LONG_PRESS_MS &&
      Math.abs(dy) < Math.abs(dx))
  );
}

// A sideways swipe on the ruler or from the start: the timeline follows the
// finger, as a scroll does, as though it could scroll before 0, so from the
// start the playhead moves to the center first and the timeline scrolls
// after.
function scrubSwipe(s: CenterPlayheadSession, touch: Touch) {
  const { swipe } = s;
  if (!swipe) {
    return;
  }
  const dx = touch.clientX - swipe.x;
  const dy = touch.clientY - swipe.y;
  swipe.samples.push({ x: touch.clientX, timeMs: performance.now() });
  if (swipe.samples.length > MAX_FINGER_SAMPLES) {
    swipe.samples.shift();
  }
  if (!swipe.sideways && !exceedsTouchSlop(dx, dy)) {
    return;
  }
  if (!swipe.sideways && !swipeScrubs(swipe, dx, dy)) {
    s.swipe = null;
    return;
  }
  if (!swipe.sideways) {
    swipe.sideways = true;
    window.clearTimeout(s.settleTimer);
    startScrub(s);
  }
  swipe.dx = dx;
  scrubBy(s, swipe.startQ, dx);
}

export function handleTouchMove(s: CenterPlayheadSession, event: TouchEvent) {
  if (event.touches.length === 1) {
    scrubSwipe(s, event.touches[0]);
    return;
  }
  if (!s.pinch || event.touches.length !== 2) {
    return;
  }
  if (event.cancelable) {
    event.preventDefault();
  }
  s.zoomRef.current.updateZoomDraft(
    pinchZoom(s.pinch.zoom, s.pinch.distance, fingerDistance(event.touches)),
  );
}

export function handleTouchEnd(s: CenterPlayheadSession, event: TouchEvent) {
  if (event.touches.length === 0) {
    endSwipe(
      s,
      event.type === "touchend" ? event.changedTouches[0] : undefined,
    );
  }
  if (s.pinch && event.touches.length < 2) {
    s.pinch = null;
    s.zoomRef.current.flushZoomDraft("Zoom timeline");
  }
}
