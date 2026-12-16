// The thumbnails the Media drawer shows: decoded frames for video and
// Lottie media, and an image's own picture.
import { useMemo } from "react";
import { logClient } from "../../app/util.ts";
import { isLottieName } from "../../lottie.ts";
import { imageThumbnailUrl, isImageMedia, type MediaItem } from "../../media";
import { hasMediaDetails } from "../../media-details.ts";
import { getThumbnailCacheKey } from "../../thumbnail-cache.ts";
import { useThumbnailCache } from "../../use-thumbnail-cache";
import { THUMBNAIL_SIZE_MAX } from "./media-drawer-model.ts";

// Frames are decoded once at the largest tile size and scaled down, so moving
// the slider never starts a decode.
const THUMBNAIL_DECODE_WIDTH = THUMBNAIL_SIZE_MAX;

// A Lottie shows its middle frame, as when it was imported.
function getThumbnailTime(media: MediaItem) {
  const durationSeconds = Math.max(0, media.durationSeconds);
  return isLottieName(media.name)
    ? durationSeconds / 2
    : Math.min(1, durationSeconds * 0.1);
}

function getThumbnailSize(media: MediaItem) {
  const aspect =
    media.width && media.height ? media.height / media.width : 9 / 16;
  return {
    width: THUMBNAIL_DECODE_WIDTH,
    height: Math.max(1, Math.round(THUMBNAIL_DECODE_WIDTH * aspect)),
  };
}

function isReady(media: MediaItem) {
  return media.availability === "ready";
}

// Video media, and a Lottie whose frame drawn at import is gone.
function needsDecodedFrame(media: MediaItem) {
  if (media.hasVideo) {
    return true;
  }
  return isLottieName(media.name) && !media.thumbnailUrl;
}

// Whether a frame of `media` is decoded for its thumbnail.
function decodesThumbnail(media: MediaItem) {
  return needsDecodedFrame(media) && !!media.previewUrl && isReady(media);
}

function thumbnailRequest(media: MediaItem) {
  const timeSeconds = getThumbnailTime(media);
  const size = getThumbnailSize(media);
  return {
    key: getThumbnailCacheKey(media.id, timeSeconds, size),
    owner: `media:${media.id}`,
    media,
    sourceUrl: media.previewUrl as string,
    timeSeconds,
    size,
  };
}

// Whether `media`, selected in the open drawer, can be read for the file
// details it was saved without.
export function needsDetailsBackfill(
  isOpen: boolean,
  media: MediaItem | undefined,
) {
  if (!isOpen || !media || !isReady(media)) {
    return false;
  }
  return !!media.previewUrl && !hasMediaDetails(media);
}

// Decodes the thumbnails of `mediaItems` while the drawer `isOpen` and
// returns the URL each item's thumbnail shows.
export function useMediaThumbnails(isOpen: boolean, mediaItems: MediaItem[]) {
  const requests = useMemo(
    () =>
      isOpen ? mediaItems.filter(decodesThumbnail).map(thumbnailRequest) : [],
    [isOpen, mediaItems],
  );
  const thumbnails = useThumbnailCache(requests, (request, error) => {
    logClient("thumbnail:error", {
      owner: request.owner,
      mediaId: request.media.id,
      message: error instanceof Error ? error.message : String(error),
    });
  });
  const decodedUrl = (media: MediaItem) =>
    thumbnails.get(
      getThumbnailCacheKey(
        media.id,
        getThumbnailTime(media),
        getThumbnailSize(media),
      ),
      `media:${media.id}`,
    );
  // An image is its own thumbnail. A Lottie's frame drawn at import doesn't
  // outlive the session, so it is drawn again when missing.
  return (media: MediaItem) => {
    const image = isImageMedia(media) && isReady(media);
    const decoded = media.hasVideo || isLottieName(media.name);
    return (
      (image && imageThumbnailUrl(media)) ||
      (decoded && decodedUrl(media)) ||
      media.thumbnailUrl
    );
  };
}
