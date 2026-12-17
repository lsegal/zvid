// Cache keys and frame times for thumbnails in the shared thumbnail cache.

import { type ClipWarp, loopMediaTime, warpSourceTime } from "./clip-warp.ts";

// The pixel size a thumbnail is decoded at. The frame is scaled to cover it.
export type ThumbnailSize = { width: number; height: number };

// A frame decoded at one size cannot stand in for another, so each size gets
// its own key.
export function getThumbnailCacheKey(
  mediaId: string,
  timeSeconds: number,
  size?: ThumbnailSize,
) {
  const key = `${mediaId}:${timeSeconds.toFixed(3)}`;
  return size ? `${key}@${size.width}x${size.height}` : key;
}

type ClipThumbnailTiming = {
  trimStartSeconds: number;
  sourceWindowStartSeconds: number;
  sourceWindowEndSeconds: number;
  warp?: ClipWarp;
};

// The source time of the first frame the compositor shows for a clip. That is
// the clip's in-point, pulled inside its source window, since the compositor
// shows nothing for times outside the window, and looped back to the media's
// start past its end, as the compositor plays it. A warped clip's in-point
// and window are in linear source time, so the in-point is mapped through its
// warp markers, which needs the song's `bpm`, before it is looped.
export function getClipThumbnailTimeSeconds(
  clip: ClipThumbnailTiming,
  mediaDurationSeconds: number,
  bpm?: number,
) {
  const warp = clip.warp && bpm && bpm > 0 ? clip.warp : undefined;
  const lower = Math.max(0, clip.sourceWindowStartSeconds);
  const upper = clip.sourceWindowEndSeconds;
  const time = Math.max(clip.trimStartSeconds, lower);
  const linearTime = upper > lower ? Math.min(time, upper) : lower;
  const sourceTime = warp
    ? Math.max(0, warpSourceTime(warp, linearTime, bpm as number).seconds)
    : linearTime;
  return loopMediaTime(sourceTime, mediaDurationSeconds);
}
