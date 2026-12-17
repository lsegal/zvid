import { useEffect, useRef, useState } from "react";
import { clampPosition, clockPosition, resumePosition } from "../playback.ts";

/** Where a take's picture comes from: the webview or host-decoded frames. */
export type TakeSource = "video" | "host";

/**
 * The playhead of a take preview, limited to the take's `duration`. The
 * webview's `<video>` drives it until the host decodes frames instead; then
 * a clock advances it while playing.
 */
export function useTakePlayback(start: number, duration: number) {
  const video = useRef<HTMLVideoElement>(null);
  const [source, setSource] = useState<TakeSource>("video");
  const [playing, setPlaying] = useState(true);
  const [position, setPosition] = useState(0);

  const restartClock = useHostClock(
    source === "host" && playing,
    duration,
    setPosition,
    setPlaying,
  );

  /** The `<video>` element while it drives playback. */
  const playingVideo = () => (source === "video" ? video.current : null);

  const toggle = () => {
    if (playing) {
      playingVideo()?.pause();
      setPlaying(false);
      return;
    }
    const from = resumePosition(position, duration);
    const element = playingVideo();
    if (element) {
      if (from !== position) element.currentTime = start + from;
      void element.play().catch(() => setPlaying(false));
    } else {
      restartClock(from);
    }
    setPosition(from);
    setPlaying(true);
  };

  // The webview can't decode the take: the host decodes frames instead.
  const switchToHostFrames = () => {
    restartClock(position);
    setPlaying(true);
    setSource("host");
  };

  const seek = (to: number) => {
    const next = clampPosition(to, duration);
    const element = playingVideo();
    if (element) {
      element.currentTime = start + next;
    } else {
      restartClock(next);
    }
    setPosition(next);
  };

  return {
    video,
    source,
    playing,
    setPlaying,
    position,
    setPosition,
    toggle,
    switchToHostFrames,
    seek,
  };
}

/**
 * Host frames: advances the playhead on a clock while `running`. Returns a
 * function that restarts the clock from a position.
 */
function useHostClock(
  running: boolean,
  duration: number,
  setPosition: (positionSec: number) => void,
  setPlaying: (playing: boolean) => void,
) {
  const clock = useRef({ fromSec: 0, atMs: 0 });

  useEffect(() => {
    if (!running) return;
    let frame = requestAnimationFrame(function tick(now) {
      const next = clockPosition(
        clock.current.fromSec,
        now - clock.current.atMs,
        duration,
      );
      setPosition(next);
      if (next >= duration) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [running, duration, setPosition, setPlaying]);

  return (fromSec: number) => {
    clock.current = { fromSec, atMs: performance.now() };
  };
}
