import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { centeredScrollLeft } from "../mobile/timeline-touch.ts";
import type { PlayheadSignal } from "../playhead-signal";
import {
  createCenterPlayheadSession,
  followWidth,
  handleScroll,
  markAtStart,
  settle,
} from "./useCenterPlayhead-session.ts";
import {
  handleTouchEnd,
  handleTouchMove,
  handleTouchStart,
} from "./useCenterPlayhead-touch.ts";

export type CenterPlayheadInputs = {
  enabled: boolean;
  timelineScrollRef: RefObject<HTMLDivElement | null>;
  playheadSignal: PlayheadSignal;
  playheadQRef: { current: number };
  setPlayheadQ: (playheadQ: number) => void;
  playbackOriginRef: { current: number };
  labelWidth: number;
  quarterPx: number;
  totalQuarters: number;
  resolvedZoom: number;
  // A tap on the ruler moves the playhead here.
  seekTo: (playheadQ: number) => void;
  isPlaying: boolean;
  setIsPlaying: (playing: boolean) => void;
  updateZoomDraft: (zoom: number | null) => void;
  flushZoomDraft: (label?: string) => void;
};

// The mobile timeline: the playhead stays at the center and the timeline
// scrolls under it. Playback and seeks scroll the timeline; a swipe scrolls
// it and moves the playhead to whatever is under the center, pausing
// playback first. Time 0 starts at the labels' edge, so near the start,
// where the timeline can't scroll, the playhead moves between there and the
// center instead, and a sideways swipe there scrubs by hand. A swipe on the
// ruler scrubs by hand too, in the same direction, and a tap on it seeks
// when the finger lifts. A scrub by hand flings on when released, as a
// scroll does. Two fingers pinch the zoom, around the playhead.
export function useCenterPlayhead({
  enabled,
  timelineScrollRef,
  playheadSignal,
  playheadQRef,
  setPlayheadQ,
  playbackOriginRef,
  labelWidth,
  quarterPx,
  totalQuarters,
  resolvedZoom,
  seekTo,
  isPlaying,
  setIsPlaying,
  updateZoomDraft,
  flushZoomDraft,
}: CenterPlayheadInputs) {
  // The scroll this hook last set or a swipe last reached, so the hook's own
  // scroll events, and the browser's when the timeline gets shorter, aren't
  // taken for a swipe.
  const appliedLeftRef = useRef<number | null>(null);
  const scrubbingRef = useRef(false);
  const geometryRef = useRef({ labelWidth, quarterPx });
  geometryRef.current = { labelWidth, quarterPx };
  const seekRef = useRef({ totalQuarters, seekTo });
  seekRef.current = { totalQuarters, seekTo };
  const playbackRef = useRef({ isPlaying, setIsPlaying });
  playbackRef.current = { isPlaying, setIsPlaying };
  const zoomRef = useRef({ resolvedZoom, updateZoomDraft, flushZoomDraft });
  zoomRef.current = { resolvedZoom, updateZoomDraft, flushZoomDraft };

  // Puts the playhead at the center. Runs on every playhead change outside
  // a swipe, and when the zoom, the view's width or the timeline's length
  // changes.
  const centerRef = useRef(() => {});
  centerRef.current = () => {
    const scroll = timelineScrollRef.current;
    if (!enabled || !scroll || scrubbingRef.current) {
      return;
    }
    const left = centeredScrollLeft(playheadSignal.get(), {
      ...geometryRef.current,
      clientWidth: scroll.clientWidth,
    });
    if (Math.abs(scroll.scrollLeft - left) < 0.5) {
      return;
    }
    scroll.scrollLeft = left;
    appliedLeftRef.current = scroll.scrollLeft;
    markAtStart(scroll);
  };

  useEffect(() => {
    if (!enabled) {
      return;
    }
    return playheadSignal.subscribe(() => centerRef.current());
  }, [enabled, playheadSignal]);

  useLayoutEffect(() => {
    void [labelWidth, quarterPx, totalQuarters];
    centerRef.current();
  }, [labelWidth, quarterPx, totalQuarters]);

  useEffect(() => {
    const scroll = timelineScrollRef.current;
    if (!enabled || !scroll) {
      return;
    }

    const s = createCenterPlayheadSession(scroll, {
      playheadSignal,
      playheadQRef,
      setPlayheadQ,
      playbackOriginRef,
      appliedLeftRef,
      scrubbingRef,
      geometryRef,
      seekRef,
      playbackRef,
      zoomRef,
      centerRef,
    });
    const onScroll = () => handleScroll(s);
    const onScrollEnd = () => settle(s);
    const onTouchStart = (event: TouchEvent) => handleTouchStart(s, event);
    const onTouchMove = (event: TouchEvent) => handleTouchMove(s, event);
    const onTouchEnd = (event: TouchEvent) => handleTouchEnd(s, event);

    const widthObserver = new ResizeObserver(() => followWidth(s));
    widthObserver.observe(scroll);
    scroll.addEventListener("scroll", onScroll, { passive: true });
    scroll.addEventListener("scrollend", onScrollEnd);
    scroll.addEventListener("touchstart", onTouchStart, { passive: true });
    scroll.addEventListener("touchmove", onTouchMove, { passive: false });
    scroll.addEventListener("touchend", onTouchEnd);
    scroll.addEventListener("touchcancel", onTouchEnd);
    centerRef.current();
    markAtStart(scroll);
    return () => {
      window.clearTimeout(s.settleTimer);
      if (s.flingFrame !== null) {
        window.cancelAnimationFrame(s.flingFrame);
      }
      scrubbingRef.current = false;
      widthObserver.disconnect();
      scroll.removeAttribute("data-at-start");
      scroll.removeEventListener("scroll", onScroll);
      scroll.removeEventListener("scrollend", onScrollEnd);
      scroll.removeEventListener("touchstart", onTouchStart);
      scroll.removeEventListener("touchmove", onTouchMove);
      scroll.removeEventListener("touchend", onTouchEnd);
      scroll.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [
    enabled,
    playbackOriginRef,
    playheadQRef,
    playheadSignal,
    setPlayheadQ,
    timelineScrollRef,
  ]);
}
