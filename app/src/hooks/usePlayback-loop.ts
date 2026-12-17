import { useEffect, useRef } from "react";
import { isBeforeLoopEnd, wrapLoopPlaybackQ } from "../app/loop-playback.ts";
import type { LoopRegion } from "../app/loop-region.ts";
import { getClipEndQ, secondsToQuarters } from "../app/timeline-math.ts";
import { findNextClipEdgeQ } from "../playhead-signal";
import type { PlaybackInputs } from "./usePlayback.ts";

export type PlaybackLoopInputs = Pick<
  PlaybackInputs,
  | "isPlaying"
  | "setIsPlaying"
  | "bpm"
  | "timelineClips"
  | "totalQuarters"
  | "playbackOriginRef"
  | "playheadQRef"
  | "playheadSignal"
  | "setPlayheadQ"
  | "setPlayheadQState"
> & {
  // Where playback stops, or 0 for the timeline's end.
  playbackStopRef: { current: number };
  // Whether playback is open-ended, as while recording, ignoring the loop.
  playbackOpenRef: { current: boolean };
  loopRegionRef: { current: LoopRegion | null };
};

// The playback loop: moves the playhead every frame while playing, wraps at
// the loop's out marker, and stops at the end.
export function usePlaybackLoop({
  isPlaying,
  setIsPlaying,
  bpm,
  timelineClips,
  totalQuarters,
  playbackOriginRef,
  playbackStopRef,
  playbackOpenRef,
  loopRegionRef,
  playheadQRef,
  playheadSignal,
  setPlayheadQ,
  setPlayheadQState,
}: PlaybackLoopInputs) {
  // Read by the playback loop, so a timeline growing during playback (as a
  // recording does) doesn't restart it.
  const totalQuartersRef = useRef(totalQuarters);
  totalQuartersRef.current = totalQuarters;
  // The clips the compositor draws, whose edges the playback loop commits
  // the playhead at.
  const renderClipsRef = useRef(timelineClips);
  renderClipsRef.current = timelineClips;
  // Read by the playback loop, so a tempo change during playback carries on
  // from where the playhead is instead of restarting the loop (#1897).
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;

  useEffect(() => {
    if (!isPlaying) {
      return;
    }

    let animationFrame = 0;
    // A loop wrap or a tempo change restarts the clock from where the
    // playhead is.
    let startedAt = performance.now();
    let originQ = playbackOriginRef.current;
    let previousQ = originQ;
    let playbackBpm = bpmRef.current;
    const findNextEdgeQ = (fromQ: number) =>
      findNextClipEdgeQ(
        renderClipsRef.current.map((clip) => ({
          startQ: clip.startQ,
          endQ: getClipEndQ(clip, playbackBpm),
        })),
        fromQ,
      );
    let nextEdgeQ = findNextEdgeQ(originQ);

    const step = (timestamp: number) => {
      // A frame's timestamp can predate `startedAt`, which would step back
      // into a loop from playback started at its out marker.
      let elapsed = Math.max(0, timestamp - startedAt) / 1000;
      if (bpmRef.current !== playbackBpm) {
        // The old tempo got the playhead this far; the new one carries on
        // from there.
        originQ += secondsToQuarters(elapsed, playbackBpm);
        startedAt = Math.max(startedAt, timestamp);
        elapsed = 0;
        playbackOriginRef.current = originQ;
        playbackBpm = bpmRef.current;
        nextEdgeQ = findNextEdgeQ(previousQ);
      }
      let nextQ = originQ + secondsToQuarters(elapsed, playbackBpm);
      const stopQ = playbackStopRef.current || totalQuartersRef.current;
      const loop = playbackOpenRef.current ? null : loopRegionRef.current;

      // Reaching the out marker jumps back to the in marker. The player and
      // the audio mix take a playhead that far off as a seek, as when the
      // playhead is moved during playback.
      const wrappedQ = wrapLoopPlaybackQ(previousQ, nextQ, loop);
      if (wrappedQ !== undefined) {
        nextQ = wrappedQ;
        originQ = wrappedQ;
        startedAt = timestamp;
        playbackOriginRef.current = wrappedQ;
        setPlayheadQ(wrappedQ);
        nextEdgeQ = findNextEdgeQ(wrappedQ);
      } else if (nextQ >= stopQ && !isBeforeLoopEnd(nextQ, loop)) {
        // A loop deleted past the last clip stops where the playhead is.
        const endQ = Math.max(stopQ, previousQ);
        setPlayheadQ(endQ);
        playbackOriginRef.current = endQ;
        setIsPlaying(false);
        return;
      }
      previousQ = nextQ;

      // Everything drawn per frame follows the signal; state only has to
      // keep up with the clips under the playhead, so it is committed only
      // when they change, at a clip edge.
      playheadQRef.current = nextQ;
      playheadSignal.set(nextQ);
      if (nextQ >= nextEdgeQ) {
        setPlayheadQState(nextQ);
        nextEdgeQ = findNextEdgeQ(nextQ);
      }
      animationFrame = window.requestAnimationFrame(step);
    };

    animationFrame = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(animationFrame);
      // Leave state where playback stopped, or where a seek batched with the
      // pause moved the live playhead.
      setPlayheadQState(playheadQRef.current);
    };
  }, [
    isPlaying,
    loopRegionRef,
    playbackOpenRef,
    playbackOriginRef,
    playbackStopRef,
    playheadQRef,
    playheadSignal,
    setIsPlaying,
    setPlayheadQ,
    setPlayheadQState,
  ]);
}
