import { useCallback, useEffect, useRef, useState } from "react";
import {
  BASE_QUARTER_PX,
  TIMELINE_PLAYBACK_SCRUB_AUDIO_IDLE_MS,
  TIMELINE_SCRUB_AUDIO_TAIL_MS,
} from "../app/constants.ts";
import { clamp } from "../app/util.ts";
import { PLAYBACK_COMMIT_INTERVAL_MS } from "../playhead-signal";
import { scrubScrollLeft } from "../scrub-scroll.ts";
import type { PlaybackInputs } from "./usePlayback.ts";

// Whether the scrubbed media is audible: for a moment after each scrub
// move, or until stopped.
export function useAudibleScrub() {
  const [isTimelineAudibleScrubbing, setIsTimelineAudibleScrubbing] =
    useState(false);
  const timelineScrubAudioTimeoutRef = useRef<number | null>(null);

  const stopTimelineAudibleScrub = useCallback(() => {
    if (timelineScrubAudioTimeoutRef.current !== null) {
      window.clearTimeout(timelineScrubAudioTimeoutRef.current);
      timelineScrubAudioTimeoutRef.current = null;
    }

    setIsTimelineAudibleScrubbing(false);
  }, []);

  const pulseTimelineAudibleScrub = useCallback(
    (durationMs: number = TIMELINE_SCRUB_AUDIO_TAIL_MS) => {
      if (timelineScrubAudioTimeoutRef.current !== null) {
        window.clearTimeout(timelineScrubAudioTimeoutRef.current);
      }

      setIsTimelineAudibleScrubbing(true);
      timelineScrubAudioTimeoutRef.current = window.setTimeout(() => {
        timelineScrubAudioTimeoutRef.current = null;
        setIsTimelineAudibleScrubbing(false);
      }, durationMs);
    },
    [],
  );

  useEffect(
    () => () => {
      stopTimelineAudibleScrub();
    },
    [stopTimelineAudibleScrub],
  );

  return {
    isTimelineAudibleScrubbing,
    stopTimelineAudibleScrub,
    pulseTimelineAudibleScrub,
  };
}

export type RulerScrubInputs = Pick<
  PlaybackInputs,
  | "timelineDragState"
  | "setTimelineDragState"
  | "timelineScrollRef"
  | "labelWidth"
  | "totalQuarters"
  | "playbackOriginRef"
  | "playheadQRef"
  | "playheadSignal"
  | "setPlayheadQState"
> & {
  // Whether playback is open-ended, as while recording.
  playbackOpenRef: { current: boolean };
  startPlayback: (fromQ?: number, options?: { open?: boolean }) => void;
  stopTimelineAudibleScrub: () => void;
  pulseTimelineAudibleScrub: (durationMs?: number) => void;
};

// The audible scrub while the ruler is dragged: moves the playhead with the
// pointer, scrolls to keep it in view, and resumes playback on release if
// it was playing.
export function useRulerScrub({
  timelineDragState,
  setTimelineDragState,
  timelineScrollRef,
  labelWidth,
  totalQuarters,
  playbackOriginRef,
  playbackOpenRef,
  playheadQRef,
  playheadSignal,
  setPlayheadQState,
  startPlayback,
  stopTimelineAudibleScrub,
  pulseTimelineAudibleScrub,
}: RulerScrubInputs) {
  useEffect(() => {
    if (!timelineDragState) {
      return;
    }

    let lastClientX = timelineDragState.pointerStartX;
    let committedAt = performance.now();
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId !== timelineDragState.pointerId) {
        return;
      }

      const timelineScroll = timelineScrollRef.current;
      if (!timelineScroll) {
        return;
      }

      // A left drag only scrubs; zooming is a right-drag on the ruler.
      const nextQuarterPx = BASE_QUARTER_PX * timelineDragState.originZoom;
      const deltaX = event.clientX - timelineDragState.pointerStartX;
      const nextPlayheadQ = clamp(
        timelineDragState.originPlayheadQ + deltaX / nextQuarterPx,
        0,
        totalQuarters,
      );
      const timelineBounds = timelineScroll.getBoundingClientRect();
      const maxScrollLeft = Math.max(
        0,
        labelWidth + totalQuarters * nextQuarterPx - timelineScroll.clientWidth,
      );

      timelineScroll.scrollLeft = scrubScrollLeft({
        playheadPx: labelWidth + nextPlayheadQ * nextQuarterPx,
        pointerX: event.clientX - timelineBounds.left,
        deltaX: event.clientX - lastClientX,
        scrollLeft: timelineScroll.scrollLeft,
        viewportWidth: timelineScroll.clientWidth,
        labelWidth,
        maxScrollLeft,
      });
      lastClientX = event.clientX;
      pulseTimelineAudibleScrub(
        timelineDragState.wasPlaying
          ? TIMELINE_PLAYBACK_SCRUB_AUDIO_IDLE_MS
          : TIMELINE_SCRUB_AUDIO_TAIL_MS,
      );
      // Scrubbing moves the live playhead, which the preview and readouts
      // follow, and commits it to state only now and then.
      playheadQRef.current = nextPlayheadQ;
      playheadSignal.set(nextPlayheadQ);
      playbackOriginRef.current = nextPlayheadQ;
      if (performance.now() - committedAt >= PLAYBACK_COMMIT_INTERVAL_MS) {
        setPlayheadQState(nextPlayheadQ);
        committedAt = performance.now();
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== timelineDragState.pointerId) {
        return;
      }

      stopTimelineAudibleScrub();
      setTimelineDragState(null);
      if (event.type === "pointerup" && timelineDragState.wasPlaying) {
        // Batched with stopTimelineAudibleScrub so the player hands the audible
        // scrub straight over to playback without pausing the media. Playback
        // that was open-ended, as while recording, stays open, so a scrub that
        // ends a recording keeps playing from the new spot (#1762).
        startPlayback(playbackOriginRef.current, {
          open: playbackOpenRef.current,
        });
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      setPlayheadQState(playheadQRef.current);
    };
  }, [
    labelWidth,
    playbackOpenRef,
    playbackOriginRef,
    playheadQRef,
    playheadSignal,
    pulseTimelineAudibleScrub,
    setPlayheadQState,
    setTimelineDragState,
    startPlayback,
    stopTimelineAudibleScrub,
    timelineDragState,
    timelineScrollRef,
    totalQuarters,
  ]);
}
