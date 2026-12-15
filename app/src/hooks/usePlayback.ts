import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  BASE_QUARTER_PX,
  TIMELINE_PLAYBACK_SCRUB_AUDIO_IDLE_MS,
  TIMELINE_SCRUB_AUDIO_TAIL_MS,
} from "../app/constants.ts";
import { halfBarTarget } from "../app/half-bar-jump.ts";
import {
  isBeforeLoopEnd,
  loopPlaybackStartQ,
  wrapLoopPlaybackQ,
} from "../app/loop-playback.ts";
import type { LoopRegion } from "../app/loop-region.ts";
import {
  getClipEndQ,
  getPlaybackRange,
  getPlaybackStopQ,
  secondsToQuarters,
} from "../app/timeline-math.ts";
import {
  playFromLoopStart,
  type SkipDirection,
  skipTarget,
} from "../app/transport-skip.ts";
import type {
  ArrangementClip,
  SourceSpan,
  TimelineDragState,
  TimelineSelection,
} from "../app/types.ts";
import { clamp } from "../app/util.ts";
import { revealScrollLeft } from "../clip-jump.ts";
import type { MediaItem } from "../media";
import {
  findNextClipEdgeQ,
  PLAYBACK_COMMIT_INTERVAL_MS,
  type PlayheadSignal,
} from "../playhead-signal";
import { scrubScrollLeft } from "../scrub-scroll.ts";

export type PlaybackInputs = {
  playbackOriginRef: { current: number };
  // What the compositor draws (see resolveRenderClips): the layer clips, or
  // the source tracks when there are none.
  timelineClips: ArrangementClip[];
  timelineClipsRef: { current: ArrangementClip[] };
  projectMediaItems: MediaItem[];
  // The source clips, whose MIDI clips play through their Synth.
  sourceSpans?: SourceSpan[];
  bpm: number;
  barLength: number;
  // The half-bar jumps land on this grid while snapping is enabled.
  snap: { unit: number; enabled: boolean };
  quarterPx: number;
  totalQuarters: number;
  // Playback loops between its in and out markers.
  loopRegion: LoopRegion | null;
  labelWidth: number;
  timelineScrollRef: RefObject<HTMLDivElement | null>;
  isPlaying: boolean;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  timelineDragState: TimelineDragState | null;
  setTimelineDragState: Dispatch<SetStateAction<TimelineDragState | null>>;
  playheadQRef: { current: number };
  playheadSignal: PlayheadSignal;
  setPlayheadQ: (nextQ: number) => void;
  setPlayheadQState: Dispatch<SetStateAction<number>>;
  setPendingSelection: Dispatch<SetStateAction<TimelineSelection | null>>;
  setSelectedClipId: Dispatch<SetStateAction<string | undefined>>;
  setStatus: (status: string) => void;
};

// The transport: starting and stopping playback, the playback loop, jumping
// the playhead, and the audible scrub while the ruler is dragged.
export function usePlayback({
  playbackOriginRef,
  timelineClips,
  timelineClipsRef,
  projectMediaItems,
  sourceSpans,
  bpm,
  barLength,
  snap,
  quarterPx,
  totalQuarters,
  loopRegion,
  labelWidth,
  timelineScrollRef,
  isPlaying,
  setIsPlaying,
  timelineDragState,
  setTimelineDragState,
  playheadQRef,
  playheadSignal,
  setPlayheadQ,
  setPlayheadQState,
  setPendingSelection,
  setSelectedClipId,
  setStatus,
}: PlaybackInputs) {
  const [isTimelineAudibleScrubbing, setIsTimelineAudibleScrubbing] =
    useState(false);
  const playbackStopRef = useRef(0);
  // Open-ended playback, as while recording, ignores the loop.
  const playbackOpenRef = useRef(false);
  const [isPlaybackOpen, setIsPlaybackOpen] = useState(false);
  // Read by the playback loop, so editing or deleting the loop during
  // playback takes effect right away.
  const loopRegionRef = useRef(loopRegion);
  loopRegionRef.current = loopRegion;
  // Read by the playback loop, so a timeline growing during playback (as a
  // recording does) doesn't restart it.
  const totalQuartersRef = useRef(totalQuarters);
  totalQuartersRef.current = totalQuarters;
  const timelineScrubAudioTimeoutRef = useRef<number | null>(null);
  // The clips the compositor draws, whose edges the playback loop commits
  // the playhead at.
  const renderClipsRef = useRef(timelineClips);
  renderClipsRef.current = timelineClips;
  // Read by the playback loop, so a tempo change during playback carries on
  // from where the playhead is instead of restarting the loop (#1897).
  const bpmRef = useRef(bpm);
  bpmRef.current = bpm;

  // Playback stops after the last playable clip, or with `open`, as when
  // recording, only when stopped; `open` during playback lets it run on from
  // where it is. With nothing playable after `fromQ`, it starts over from the
  // start. Play at or past a loop's out marker starts from its in marker.
  const startPlayback = useCallback(
    (fromQ?: number, options?: { open?: boolean }) => {
      playbackOpenRef.current = Boolean(options?.open);
      setIsPlaybackOpen(Boolean(options?.open));
      if (options?.open) {
        fromQ ??= playheadQRef.current;
        playbackStopRef.current = Number.POSITIVE_INFINITY;
        if (!isPlaying) {
          playbackOriginRef.current = fromQ;
          setIsPlaying(true);
        }
        return;
      }
      const loop = loopRegionRef.current;
      fromQ ??= loopPlaybackStartQ(playheadQRef.current, loop);
      const range = getPlaybackRange(
        timelineClips,
        projectMediaItems,
        fromQ,
        bpm,
        sourceSpans,
      );
      if (!range) {
        setStatus("No playable source clips on the timeline.");
        return;
      }

      // Play at the end restarts from the start, but playback headed for a
      // loop's out marker starts where it is, even with nothing left to play.
      const { startQ, stopQ } = isBeforeLoopEnd(fromQ, loop)
        ? {
            startQ: fromQ,
            stopQ: getPlaybackStopQ(
              timelineClips,
              projectMediaItems,
              fromQ,
              bpm,
              sourceSpans,
            ),
          }
        : range;
      if (startQ !== fromQ) {
        setPlayheadQ(startQ);
      }
      playbackOriginRef.current = startQ;
      playbackStopRef.current = stopQ;
      setIsPlaying(true);
    },
    [
      bpm,
      isPlaying,
      playbackOriginRef,
      playheadQRef,
      projectMediaItems,
      setIsPlaying,
      setPlayheadQ,
      setStatus,
      sourceSpans,
      timelineClips,
    ],
  );

  // An explicit transport action during a ruler scrub decides the state after
  // release, so drop the pending resume.
  const cancelScrubPlaybackResume = useCallback(() => {
    setTimelineDragState((current) =>
      current?.wasPlaying ? { ...current, wasPlaying: false } : current,
    );
  }, [setTimelineDragState]);

  // Scrolls the timeline so the beat at `targetQ` is in view.
  const revealTimelineAt = useCallback(
    (targetQ: number) => {
      const timelineScroll = timelineScrollRef.current;
      if (!timelineScroll) {
        return;
      }
      const nextScrollLeft = revealScrollLeft({
        targetPx: labelWidth + targetQ * quarterPx,
        scrollLeft: timelineScroll.scrollLeft,
        viewportWidth: timelineScroll.clientWidth,
        labelWidth,
        maxScrollLeft: timelineScroll.scrollWidth - timelineScroll.clientWidth,
      });
      if (nextScrollLeft !== timelineScroll.scrollLeft) {
        timelineScroll.scrollTo({ left: nextScrollLeft, behavior: "smooth" });
      }
    },
    [labelWidth, quarterPx, timelineScrollRef],
  );

  // Moves the playhead to `startQ`, scrolled into view. Playback carries on
  // from there.
  const jumpPlayheadTo = useCallback(
    (startQ: number) => {
      setPlayheadQ(startQ);
      playbackOriginRef.current = startQ;
      if (isPlaying) {
        // The playback loop only restarts from the new origin when it stops
        // first, so the pause commits before playback starts again.
        cancelScrubPlaybackResume();
        flushSync(() => setIsPlaying(false));
        if (!playbackOpenRef.current) {
          startPlayback(startQ);
        } else {
          // Open-ended playback, as when a jump ends a recording, runs on
          // from the new spot like pressing Record does (#1762).
          setIsPlaying(true);
        }
      }

      revealTimelineAt(startQ);
    },
    [
      cancelScrubPlaybackResume,
      isPlaying,
      playbackOriginRef,
      revealTimelineAt,
      setIsPlaying,
      setPlayheadQ,
      startPlayback,
    ],
  );

  // Ctrl/Cmd-click on an arrangement clip: select it and move the playhead to
  // its start.
  const jumpToClipStart = useCallback(
    (clipId: string) => {
      const clip = timelineClipsRef.current.find(
        (candidate) => candidate.id === clipId,
      );
      if (!clip) {
        return;
      }

      setPendingSelection(null);
      setSelectedClipId(clip.id);
      jumpPlayheadTo(clip.startQ);
    },
    [jumpPlayheadTo, setPendingSelection, setSelectedClipId, timelineClipsRef],
  );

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
    playbackOriginRef,
    playheadQRef,
    playheadSignal,
    setIsPlaying,
    setPlayheadQ,
    setPlayheadQState,
  ]);

  async function handleTransportToggle() {
    // Playback with nothing to play, as while recording, can still stop.
    if (isPlaying) {
      cancelScrubPlaybackResume();
      setIsPlaying(false);
      return;
    }
    if (!timelineClips.length) {
      return;
    }

    cancelScrubPlaybackResume();

    startPlayback();
  }

  // Ctrl/Cmd+Play: from the loop's in marker, or plain Play without a loop.
  function playTimelineFromLoopStart() {
    if (!timelineClips.length) {
      handleTransportToggle();
      return;
    }

    cancelScrubPlaybackResume();
    playFromLoopStart(loopRegionRef.current, {
      isPlaying,
      togglePlayback: handleTransportToggle,
      jumpPlayheadTo,
      startPlayback,
    });
  }

  // Where playback from the start stops: the end the skip-forward button
  // jumps to.
  const playbackEndQ = useMemo(
    () =>
      getPlaybackStopQ(timelineClips, projectMediaItems, 0, bpm, sourceSpans),
    [bpm, projectMediaItems, sourceSpans, timelineClips],
  );

  // The outer skip buttons: to the loop's markers or the timeline's ends.
  function skipToEdge(direction: SkipDirection) {
    const { targetQ } = skipTarget(
      direction,
      playheadQRef.current,
      loopRegionRef.current,
      playbackEndQ,
    );
    jumpPlayheadTo(targetQ);
  }

  // The transport's inner buttons: half a bar, onto the snap grid when
  // snapping is on.
  function jumpHalfBar(direction: -1 | 1) {
    jumpPlayheadTo(
      halfBarTarget(direction, playheadQRef.current, {
        barLength,
        snapUnit: snap.unit,
        snap: snap.enabled,
        totalQuarters,
      }),
    );
  }

  return {
    // How many clips playback can play; Space does nothing without any.
    playableClipCount: timelineClips.length,
    isTimelineAudibleScrubbing,
    startPlayback,
    cancelScrubPlaybackResume,
    jumpPlayheadTo,
    jumpToClipStart,
    revealTimelineAt,
    stopTimelineAudibleScrub,
    pulseTimelineAudibleScrub,
    handleTransportToggle,
    playFromLoopStart: playTimelineFromLoopStart,
    playbackEndQ,
    skipToEdge,
    jumpHalfBar,
    // The loop playback wraps at.
    playbackLoopRegion: isPlaybackOpen ? null : loopRegion,
  };
}
