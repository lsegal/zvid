import type { RefObject } from "react";
import {
  clampPosition,
  needsHostFrames,
  videoShowsNothing,
} from "../playback.ts";

type Props = {
  video: RefObject<HTMLVideoElement | null>;
  /** The take's file. */
  src: string;
  /** Where the take starts in its file, in seconds. */
  start: number;
  duration: number;
  onPlayingChange: (playing: boolean) => void;
  /** The playhead moved to `positionSec` into the take. */
  onPosition: (positionSec: number) => void;
  /** The webview can't decode the take; the host should decode frames. */
  onNeedsHostFrames: () => void;
  onFailure: (message: string) => void;
};

/** Plays a take's range of its file in the webview. */
export function TakeVideo({
  video,
  src,
  start,
  duration,
  onPlayingChange,
  onPosition,
  onNeedsHostFrames,
  onFailure,
}: Props) {
  return (
    // biome-ignore lint/a11y/useMediaCaption: takes are camera video; their sound is in the Live set
    <video
      ref={video}
      className="take-preview-video"
      src={`${src}#t=${start},${start + duration}`}
      autoPlay
      playsInline
      onPlay={() => onPlayingChange(true)}
      onPause={() => onPlayingChange(false)}
      onLoadedMetadata={(event) => {
        if (showsNothing(event.currentTarget)) onNeedsHostFrames();
      }}
      onTimeUpdate={(event) => {
        const element = event.currentTarget;
        if (showsNothing(element)) {
          onNeedsHostFrames();
          return;
        }
        const at = element.currentTime - start;
        if (at >= duration && !element.paused) element.pause();
        onPosition(clampPosition(at, duration));
      }}
      onError={(event) => {
        if (needsHostFrames(event.currentTarget.error?.code)) {
          onNeedsHostFrames();
        } else {
          onFailure("This take couldn't be loaded.");
        }
      }}
    />
  );
}

/** Whether `video` plays without a picture; see {@link videoShowsNothing}. */
function showsNothing(video: HTMLVideoElement): boolean {
  let advancedSec = 0;
  for (let i = 0; i < video.played.length; i++) {
    advancedSec += video.played.end(i) - video.played.start(i);
  }
  return videoShowsNothing({
    videoWidth: video.videoWidth,
    videoHeight: video.videoHeight,
    advancedSec,
    decodedFrames: video.getVideoPlaybackQuality?.().totalVideoFrames,
  });
}
