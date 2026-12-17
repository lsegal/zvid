import {
  CLIP_FILMSTRIP_HEIGHT_PX,
  type Filmstrip,
  getFilmstripTileOwner,
  SOURCE_SPAN_FILMSTRIP_HEIGHT_PX,
} from "../app/filmstrip.ts";
import { getClipDurationQ, quartersToSeconds } from "../app/timeline-math.ts";
import type { ArrangementClip, SourceSpan } from "../app/types.ts";
import {
  type FilmstripClip,
  type FilmstripRange,
  getClipFilmstripTiles,
  getFilmstripDecodeSize,
  getFilmstripTileWidthPx,
  getSourceSpanFilmstripClip,
} from "../clip-filmstrip.ts";
import { isPlaceholderClip } from "../clip-media-state";
import { type MediaItem, showsPicture } from "../media";
import {
  getClipThumbnailTimeSeconds,
  getThumbnailCacheKey,
  type ThumbnailRequest,
  type ThumbnailSize,
} from "../thumbnail-cache.ts";

// How the timeline lays out filmstrips: its tempo and zoom, the display's
// pixel ratio and the pixel range filmstrip tiles are made for.
export type FilmstripView = {
  bpm: number;
  quarterPx: number;
  pixelRatio: number;
  range: FilmstripRange;
};

type ClipPieces = ReadonlyArray<readonly [string, ArrangementClip]>;

type MediaById = ReadonlyMap<string, MediaItem>;

function getMedia(mediaById: MediaById, mediaId: string | undefined) {
  return mediaId ? mediaById.get(mediaId) : undefined;
}

// Whether `media` has a picture that can be shown now.
function showsReadyPicture(media: MediaItem | undefined): media is MediaItem {
  return (
    !!media &&
    showsPicture(media) &&
    !!media.previewUrl &&
    media.availability === "ready"
  );
}

// The filmstrip of `clip`, placed on the timeline at `item`, near the range.
function buildFilmstrip(
  media: MediaItem,
  heightPx: number,
  clip: FilmstripClip,
  item: Pick<SourceSpan, "startQ" | "durationSeconds">,
  view: FilmstripView,
): Filmstrip {
  const { bpm, quarterPx, pixelRatio, range } = view;
  const tileWidthPx = getFilmstripTileWidthPx(
    heightPx,
    media.width,
    media.height,
  );
  return {
    media,
    size: getFilmstripDecodeSize(tileWidthPx, heightPx, pixelRatio),
    tiles: getClipFilmstripTiles({
      clip,
      mediaDurationSeconds: media.durationSeconds,
      clipLeftPx: item.startQ * quarterPx,
      clipWidthPx: getClipDurationQ(item, bpm) * quarterPx,
      tileWidthPx,
      secondsPerPx: quartersToSeconds(1, bpm) / quarterPx,
      range,
      bpm,
    }),
  };
}

// The filmstrip tiles of each online video clip piece near the visible
// range.
export function getClipFilmstrips(
  pieces: ClipPieces,
  mediaById: MediaById,
  view: FilmstripView,
) {
  const filmstrips = new Map<string, Filmstrip>();
  for (const [pieceKey, clip] of pieces) {
    const media = getMedia(mediaById, clip.mediaId);
    if (isPlaceholderClip(clip) || !showsReadyPicture(media)) {
      continue;
    }

    filmstrips.set(
      pieceKey,
      buildFilmstrip(media, CLIP_FILMSTRIP_HEIGHT_PX, clip, clip, view),
    );
  }
  return filmstrips;
}

// The filmstrip tiles of each online video source span near the visible
// range.
export function getSpanFilmstrips(
  spans: SourceSpan[],
  mediaById: MediaById,
  view: FilmstripView,
) {
  const filmstrips = new Map<string, Filmstrip>();
  for (const span of spans) {
    const media = getMedia(mediaById, span.mediaId);
    if (!showsReadyPicture(media)) {
      continue;
    }

    filmstrips.set(
      span.id,
      buildFilmstrip(
        media,
        SOURCE_SPAN_FILMSTRIP_HEIGHT_PX,
        getSourceSpanFilmstripClip(span),
        span,
        view,
      ),
    );
  }
  return filmstrips;
}

export type ThumbnailRequestInputs = {
  bpm: number;
  pieces: ClipPieces;
  shownSourceSpans: SourceSpan[];
  mediaItemsById: MediaById;
  clipFilmstrips: ReadonlyMap<string, Filmstrip>;
  spanFilmstrips: ReadonlyMap<string, Filmstrip>;
};

// Source spans and layer clips share one thumbnail cache, so a frame both
// show is decoded once. Spans show the frame at their start and clips the
// first frame the compositor shows for them, until their own filmstrip
// tiles are ready. That frame is decoded at the filmstrip's tile size, so it
// is the same cache entry as the first tile.
export function getThumbnailRequests({
  bpm,
  pieces,
  shownSourceSpans,
  mediaItemsById,
  clipFilmstrips,
  spanFilmstrips,
}: ThumbnailRequestInputs) {
  const requests: ThumbnailRequest<MediaItem>[] = [];
  const addRequest = (
    owner: string,
    media: MediaItem | undefined,
    size: ThumbnailSize | undefined,
    timeSeconds: (media: MediaItem) => number,
  ) => {
    // An image's tiles show the image itself, which needs no decoding.
    if (
      !media?.hasVideo ||
      !media.previewUrl ||
      media.availability !== "ready"
    ) {
      return;
    }

    const time = timeSeconds(media);
    requests.push({
      key: getThumbnailCacheKey(media.id, time, size),
      owner,
      media,
      sourceUrl: media.previewUrl,
      timeSeconds: time,
      size,
    });
  };

  for (const span of shownSourceSpans) {
    addRequest(
      `span:${span.id}`,
      getMedia(mediaItemsById, span.mediaId),
      spanFilmstrips.get(span.id)?.size,
      () => span.trimStartSeconds,
    );
  }
  for (const [pieceKey, clip] of pieces) {
    if (isPlaceholderClip(clip)) {
      continue;
    }

    addRequest(
      `clip:${pieceKey}`,
      getMedia(mediaItemsById, clip.mediaId),
      clipFilmstrips.get(pieceKey)?.size,
      (media) => getClipThumbnailTimeSeconds(clip, media.durationSeconds, bpm),
    );
  }
  for (const [kind, filmstrips] of [
    ["clip", clipFilmstrips],
    ["span", spanFilmstrips],
  ] as const) {
    for (const [id, { media, size, tiles }] of filmstrips) {
      for (const tile of tiles) {
        addRequest(
          getFilmstripTileOwner(kind, id, tile.index),
          media,
          size,
          () => tile.timeSeconds,
        );
      }
    }
  }
  return requests;
}
