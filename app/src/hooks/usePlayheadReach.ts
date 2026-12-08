import { useLayoutEffect, useRef, useState } from "react";
import type { PlayheadSignal } from "../playhead-signal";

export type PlayheadReachInputs = {
  enabled: boolean;
  playheadSignal: PlayheadSignal;
  // Where the timeline ends without the playhead.
  endQ: number;
  barLength: number;
  quarterPx: number;
};

// How far the timeline has to reach for a playhead past `endQ`, or 0 for one
// within it. The phone timeline can only center a playhead it reaches
// (useCenterPlayhead), and deleting the last clip can leave one past the end.
// It grows a bar at a time, so playback past the end doesn't render every
// frame, and keeps its length until the playhead is back before `endQ`, so a
// swipe can go back and forth.
export function usePlayheadReach({
  enabled,
  playheadSignal,
  endQ,
  barLength,
  quarterPx,
}: PlayheadReachInputs) {
  const [reachQ, setReachQ] = useState(0);
  const reachRef = useRef(0);

  // Before paint, so an edit never shows the timeline too short.
  useLayoutEffect(() => {
    const update = () => {
      // A browser rounds the scroll, so a swipe to the end can land a
      // fraction of a pixel past it.
      const playheadQ = playheadSignal.get() - 1 / quarterPx;
      const nextReachQ =
        enabled && playheadQ > endQ
          ? Math.max(
              reachRef.current,
              Math.ceil(playheadQ / barLength) * barLength,
            )
          : 0;
      if (nextReachQ !== reachRef.current) {
        reachRef.current = nextReachQ;
        setReachQ(nextReachQ);
      }
    };
    update();
    return enabled ? playheadSignal.subscribe(update) : undefined;
  }, [barLength, enabled, endQ, playheadSignal, quarterPx]);

  return reachQ;
}
